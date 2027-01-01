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
 * @fileoverview `PrefabView` (`three-live/prefabs`, experimental): draws many
 * copies of a few GLB models at the positions it is given each frame.
 */

import {
  Color,
  DirectionalLight,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedMesh,
  LoadingManager,
  Matrix4,
  NeutralToneMapping,
  PCFShadowMap,
  PerspectiveCamera,
  PMREMGenerator,
  Scene,
  Texture,
  Vector3,
  WebGLRenderer,
} from 'three';
import type {Material, Mesh, WebGLRenderTarget} from 'three';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';

import {createStudioEnvironmentScene} from './environment-scene';
import {PREFAB_POSE_STRIDE, PrefabBatches} from './prefab-batches';
import {bakeGeometry, checkSelfContained} from './prefab-glb';

export {PREFAB_POSE_STRIDE};

export interface PrefabViewOptions {
  /** One directional shadow around the camera target. Default `true`. */
  shadows?: boolean;
  /** Default `true`. */
  antialias?: boolean;
  /** Keep the last frame readable after it is shown. `snapshot()` doesn't need it. */
  preserveDrawingBuffer?: boolean;
}

/** Same default on Android and iOS. */
const DEFAULT_SKY = 0x9ad4f5;
const LIGHT_DIRECTION = new Vector3(0.5, 1, 0.8).normalize();
const LIGHT_INTENSITY = 2;
const ENVIRONMENT_INTENSITY = 0.45;
/** Shadows cover this many meters on each side of the camera target. */
const SHADOW_RANGE = 25;
const SHADOW_MAP_SIZE = 2048;
const CAMERA_NEAR = 0.1;
const CAMERA_FAR = 500;

/** Every mesh of one prefab. They share one instance matrix buffer. */
interface Prefab {
  readonly meshes: InstancedMesh[];
  matrices: InstancedBufferAttribute;
  readonly uploadRange: {start: number; count: number};
}

function createMatrixAttribute(array: Float32Array): InstancedBufferAttribute {
  const attribute = new InstancedBufferAttribute(array, 16);
  attribute.setUsage(DynamicDrawUsage);
  return attribute;
}

/**
 * Draws prefab copies into a canvas. The host owns the frame loop: call
 * `draw()` once per displayed frame, and stop calling it to pause.
 *
 * Models are in meters, Y up, facing +Z, with the origin at the feet.
 */
export class PrefabView {
  readonly canvas: HTMLCanvasElement;
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(50, 1, CAMERA_NEAR, CAMERA_FAR);
  private readonly light = new DirectionalLight(0xffffff, LIGHT_INTENSITY);
  private readonly environment: WebGLRenderTarget;
  private readonly lightRight = new Vector3();
  private readonly lightUp = new Vector3();
  private readonly target = new Vector3();
  private prefabs: Prefab[] = [];
  private batches = new PrefabBatches(0);
  private loadId = 0;
  private disposed = false;

  constructor(canvas: HTMLCanvasElement, options: PrefabViewOptions = {}) {
    this.canvas = canvas;
    this.renderer = new WebGLRenderer({
      canvas,
      antialias: options.antialias ?? true,
      preserveDrawingBuffer: options.preserveDrawingBuffer ?? false,
    });
    this.renderer.toneMapping = NeutralToneMapping;
    this.renderer.shadowMap.enabled = options.shadows ?? true;
    this.renderer.shadowMap.type = PCFShadowMap;

    const pmrem = new PMREMGenerator(this.renderer);
    const studio = createStudioEnvironmentScene('neutral');
    this.environment = pmrem.fromScene(studio.scene, 0.04);
    studio.dispose();
    pmrem.dispose();
    this.scene.environment = this.environment.texture;
    this.scene.environmentIntensity = ENVIRONMENT_INTENSITY;
    this.scene.background = new Color(DEFAULT_SKY);

    const {shadow} = this.light;
    this.light.castShadow = true;
    shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
    shadow.camera.left = shadow.camera.bottom = -SHADOW_RANGE;
    shadow.camera.right = shadow.camera.top = SHADOW_RANGE;
    shadow.camera.near = 1;
    shadow.camera.far = SHADOW_RANGE * 4;
    shadow.bias = -0.0002;
    shadow.normalBias = 0.03;
    this.scene.add(this.light, this.light.target);
    new Matrix4()
      .lookAt(LIGHT_DIRECTION, new Vector3(), new Vector3(0, 1, 0))
      .extractBasis(this.lightRight, this.lightUp, new Vector3());
    this.aimLight();
  }

  /**
   * Loads the models, replacing any earlier ones. A model's place in the list
   * is its prefab index. Each must be a self-contained GLB; Draco, meshopt and
   * KTX2 compression aren't supported. If one fails, the earlier models stay.
   */
  async load(prefabs: ReadonlyArray<ArrayBuffer | Uint8Array>): Promise<void> {
    this.assertLive();
    const id = ++this.loadId;
    const results = await Promise.allSettled(prefabs.map((glb) => this.loadPrefab(glb)));
    const loaded = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    const failed = results.findIndex((r) => r.status === 'rejected');
    if (failed >= 0 || id !== this.loadId || this.disposed) {
      disposePrefabs(loaded);
      if (failed >= 0) {
        const {reason} = results[failed] as PromiseRejectedResult;
        throw new Error(`Prefab ${failed}: ${reason instanceof Error ? reason.message : reason}`);
      }
      throw new Error('load() was replaced by a later load() or dispose()');
    }
    this.clearPrefabs();
    this.prefabs = loaded;
    this.batches = new PrefabBatches(loaded.length);
    for (const prefab of loaded) {
      for (const mesh of prefab.meshes) this.scene.add(mesh);
    }
  }

  /**
   * Draws one frame.
   *
   * @param poses 12 floats per slot: prefab index + 1 (0 when empty),
   *     generation, position xyz, unit quaternion xyzw, scale xyz (positive).
   *     Drawn as given, without smoothing.
   * @param camera Position xyz, look-at target xyz, vertical field of view in
   *     degrees. Ignored, keeping the last view, if a number isn't finite.
   */
  draw(poses: Float32Array, camera: ArrayLike<number>): void {
    this.assertLive();
    this.batches.update(poses);
    for (let i = 0; i < this.prefabs.length; i++) {
      const prefab = this.prefabs[i]!;
      const count = this.batches.counts[i]!;
      const array = this.batches.matrices[i]!;
      if (prefab.matrices.array !== array) {
        prefab.matrices = createMatrixAttribute(array);
        for (const mesh of prefab.meshes) {
          mesh.dispose(); // Frees the old, smaller matrix buffer.
          mesh.instanceMatrix = prefab.matrices;
        }
      }
      for (const mesh of prefab.meshes) {
        mesh.count = count;
        mesh.visible = count > 0;
      }
      if (count > 0) {
        prefab.uploadRange.count = count * 16;
        prefab.matrices.clearUpdateRanges();
        prefab.matrices.updateRanges.push(prefab.uploadRange);
        prefab.matrices.needsUpdate = true;
      }
    }
    this.aimCamera(camera);
    this.renderer.render(this.scene, this.camera);
  }

  /** Sets the sky color: a CSS color string or 0xRRGGBB. */
  setBackground(color: string | number): void {
    (this.scene.background as Color).set(color);
  }

  /** Sets the drawing size in CSS pixels. The host sets the canvas's CSS size. */
  resize(width: number, height: number, pixelRatio = 1): void {
    this.assertLive();
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(Math.max(1, width), Math.max(1, height), false);
    this.camera.aspect = Math.max(1, width) / Math.max(1, height);
    this.camera.updateProjectionMatrix();
  }

  /** Renders the last frame again and returns it as a PNG data URL. */
  snapshot(): string {
    this.assertLive();
    this.renderer.render(this.scene, this.camera);
    return this.canvas.toDataURL('image/png');
  }

  /** Frees all GPU memory. The view can't be used afterwards. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearPrefabs();
    this.light.dispose();
    this.environment.dispose();
    this.renderer.dispose();
  }

  private assertLive(): void {
    if (this.disposed) throw new Error('PrefabView was disposed');
  }

  private async loadPrefab(source: ArrayBuffer | Uint8Array): Promise<Prefab> {
    const glb = source instanceof Uint8Array ? source : new Uint8Array(source);
    checkSelfContained(glb);
    // GLTFLoader needs an ArrayBuffer that starts at the GLB header.
    const buffer = glb.byteLength === glb.buffer.byteLength ? glb.buffer : glb.slice().buffer;
    // A private manager keeps these loads out of the page's own progress events.
    const gltf = await new GLTFLoader(new LoadingManager()).parseAsync(buffer as ArrayBuffer, '');
    gltf.scene.updateMatrixWorld(true);
    const matrices = createMatrixAttribute(new Float32Array(16));
    const meshes: InstancedMesh[] = [];
    gltf.scene.traverse((object) => {
      const mesh = object as Mesh;
      if (!mesh.isMesh) return;
      const material = mesh.material as Material;
      const instanced = new InstancedMesh(bakeGeometry(mesh), material, 0);
      instanced.instanceMatrix = matrices;
      instanced.castShadow = !material.transparent;
      instanced.receiveShadow = true;
      // three.js would compute the bounds once and then cull copies that moved.
      instanced.frustumCulled = false;
      instanced.visible = false;
      meshes.push(instanced);
    });
    if (meshes.length === 0) throw new Error('the GLB has no meshes');
    return {meshes, matrices, uploadRange: {start: 0, count: 0}};
  }

  private aimCamera(camera: ArrayLike<number>): void {
    for (let i = 0; i < 7; i++) if (!Number.isFinite(camera[i])) return;
    this.camera.position.set(camera[0]!, camera[1]!, camera[2]!);
    this.target.set(camera[3]!, camera[4]!, camera[5]!);
    // Looking straight up or down, "up" on screen is -Z on every platform.
    const dx = camera[3]! - camera[0]!;
    const dz = camera[5]! - camera[2]!;
    if (Math.hypot(dx, dz) < 1e-4) this.camera.up.set(0, 0, -1);
    else this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this.target);
    const fov = Math.min(170, Math.max(1, camera[6]!));
    if (fov !== this.camera.fov) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
    this.aimLight();
  }

  /** Keeps the shadow area on the camera target, in whole texels so edges don't shimmer. */
  private aimLight(): void {
    const texel = (SHADOW_RANGE * 2) / SHADOW_MAP_SIZE;
    const center = this.light.target.position.copy(this.target);
    const right = this.target.dot(this.lightRight);
    const up = this.target.dot(this.lightUp);
    center.addScaledVector(this.lightRight, Math.round(right / texel) * texel - right);
    center.addScaledVector(this.lightUp, Math.round(up / texel) * texel - up);
    this.light.position.copy(center).addScaledVector(LIGHT_DIRECTION, SHADOW_RANGE * 2);
  }

  private clearPrefabs(): void {
    for (const {meshes} of this.prefabs) this.scene.remove(...meshes);
    disposePrefabs(this.prefabs);
    this.prefabs = [];
    this.batches = new PrefabBatches(0);
  }
}

function disposePrefabs(prefabs: Prefab[]): void {
  for (const {meshes} of prefabs) {
    for (const mesh of meshes) {
      mesh.dispose();
      mesh.geometry.dispose();
      const material = mesh.material as Material;
      for (const value of Object.values(material)) {
        if (!(value instanceof Texture)) continue;
        value.dispose();
        (value.image as Partial<ImageBitmap> | null)?.close?.();
      }
      material.dispose();
    }
  }
}
