/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Renderer-independent Three.js adapter for Three-Live's
 * `KHR_interactivity` Behavior Graph VM (`InteractivityVM`).
 *
 * Reuses `InteractivityVM` directly without duplicating graph execution logic,
 * synchronizing validated glTF pointer mutations (node TRS, visibility,
 * material PBR factors, emissive, morph weights, animations, and custom events)
 * onto standard upstream Three.js `Object3D` and `Material` instances.
 */

import {
  type InteractivityGraph,
  type InteractivityValue,
  InteractivityVM,
} from './plugins/interactivity';

export interface ThreeInteractivityEvent {
  readonly id: string;
  readonly values: Readonly<Record<string, InteractivityValue>>;
}

export type ThreeInteractivityEventListener = (
  event: ThreeInteractivityEvent,
) => void;

export interface ThreeSelectHitLike {
  readonly object?: {
    name?: string;
    userData?: Record<string, unknown>;
    parent?: unknown;
  };
  readonly point?: {x: number; y: number; z: number} | readonly number[];
  readonly face?: {normal?: {x: number; y: number; z: number}} | null;
  readonly distance?: number;
  readonly nodeIndex?: number;
  readonly meshIndex?: number;
  readonly meshName?: string;
}

export interface ThreeInteractivityBinding {
  // tslint:disable-next-line:no-any
  readonly gltf: any;
  // tslint:disable-next-line:no-any
  readonly nodes: readonly any[];
  // tslint:disable-next-line:no-any
  readonly materials: readonly any[];
  // tslint:disable-next-line:no-any
  readonly root: any;
  // tslint:disable-next-line:no-any
  readonly animations?: readonly any[];
  // tslint:disable-next-line:no-any
  readonly THREE?: any;
}

/**
 * Resolves the glTF node index for a standard Three.js `Object3D` by walking up
 * `parent` until `userData.gltfNodeIndex` is found.
 */
function findGltfNodeIndex(
  // tslint:disable-next-line:no-any
  obj: any,
): number {
  let cur = obj;
  for (let depth = 0; cur && depth < 128; depth++) {
    const idx = cur.userData?.gltfNodeIndex;
    if (typeof idx === 'number' && Number.isInteger(idx) && idx >= 0) {
      return idx;
    }
    cur = cur.parent;
  }
  return -1;
}

/**
 * Standard Three.js runtime wrapper around Three-Live's sandboxed
 * `InteractivityVM`. Safe to instantiate independently per scene.
 */
export class ThreeInteractivityRuntime {
  private readonly vm: InteractivityVM;
  private readonly binding: ThreeInteractivityBinding;
  private readonly listeners = new Set<ThreeInteractivityEventListener>();
  // tslint:disable-next-line:no-any
  private mixer: any = null;
  // tslint:disable-next-line:no-any
  private activeAction: any = null;
  private disposed = false;

  constructor(binding: ThreeInteractivityBinding, graph: InteractivityGraph) {
    this.binding = binding;

    if (
      binding.THREE &&
      typeof binding.THREE.AnimationMixer === 'function' &&
      binding.animations &&
      binding.animations.length > 0
    ) {
      this.mixer = new binding.THREE.AnimationMixer(binding.root);
    }

    // Minimal duck-typed viewer host expected by `InteractivityVM`.
    const hostBridge = {
      gltf: binding.gltf,
      meshes: [] as unknown[],
      animations: binding.animations || [],
      container: {
        dispatchEvent: (ev: {detail?: ThreeInteractivityEvent}) => {
          const detail = ev?.detail;
          if (!detail || typeof detail.id !== 'string') return;
          for (const listener of this.listeners) {
            try {
              listener(detail);
            } catch {
              // Isolate host listener exceptions from the VM loop.
            }
          }
        },
      },
      playAnimation: (name?: string) => {
        if (!this.mixer || !binding.animations?.length) return;
        const clip = name
          ? binding.animations.find((a) => a?.name === name) ??
            binding.animations[0]
          : binding.animations[0];
        if (!clip) return;
        this.activeAction?.stop?.();
        this.activeAction = this.mixer.clipAction(clip);
        this.activeAction.reset().play();
      },
      pauseAnimation: () => {
        if (this.activeAction) {
          this.activeAction.paused = true;
        }
      },
      evaluateAnimation: (time: number) => {
        if (this.mixer && Number.isFinite(time)) {
          this.mixer.setTime(time);
        }
      },
      render: () => {
        this.syncToThree();
      },
    };

    this.vm = new InteractivityVM(hostBridge, binding.gltf, graph);
  }

  /** Fires `event/onStart` nodes and synchronizes initial state to Three.js. */
  public start(): void {
    if (this.disposed) return;
    this.vm.fireOnStart();
    this.syncToThree();
  }

  /**
   * Advances tweens, delays, `event/onTick` nodes, and any bound
   * `THREE.AnimationMixer` by `dt` seconds.
   */
  public tick(dt: number): void {
    if (this.disposed || !Number.isFinite(dt) || dt < 0) return;
    this.vm.tick(dt);
    if (this.mixer) {
      this.mixer.update(Math.min(dt, 0.25));
    }
    this.syncToThree();
  }

  /**
   * Dispatches a selection event from a Three.js `Raycaster` intersection,
   * an `Object3D`, a node name, or a structured hit descriptor.
   */
  public select(
    target:
      | string
      | ThreeSelectHitLike
      // tslint:disable-next-line:no-any
      | {isObject3D?: boolean; name?: string; userData?: Record<string, any>},
  ): void {
    if (this.disposed || !target) return;

    let nodeIndex = -1;
    let meshIndex = -1;
    let meshName = '';
    let hitPoint: [number, number, number] | undefined;
    let normal: [number, number, number] | undefined;
    let distance: number | undefined;

    if (typeof target === 'string') {
      meshName = target;
      nodeIndex = this.binding.nodes.findIndex((n) => n?.name === target);
    } else if ('isObject3D' in target && target.isObject3D) {
      nodeIndex = findGltfNodeIndex(target);
      meshName = target.name || '';
    } else {
      const hit = target as ThreeSelectHitLike;
      nodeIndex =
        typeof hit.nodeIndex === 'number'
          ? hit.nodeIndex
          : findGltfNodeIndex(hit.object);
      meshIndex = typeof hit.meshIndex === 'number' ? hit.meshIndex : -1;
      meshName = hit.meshName || hit.object?.name || '';
      if (hit.point) {
        if (Array.isArray(hit.point)) {
          hitPoint = [
            Number(hit.point[0]) || 0,
            Number(hit.point[1]) || 0,
            Number(hit.point[2]) || 0,
          ];
        } else {
          const pt = hit.point as {x: number; y: number; z: number};
          hitPoint = [pt.x || 0, pt.y || 0, pt.z || 0];
        }
      }
      if (hit.face?.normal) {
        normal = [
          hit.face.normal.x || 0,
          hit.face.normal.y || 1,
          hit.face.normal.z || 0,
        ];
      }
      if (typeof hit.distance === 'number') {
        distance = hit.distance;
      }
    }

    if (nodeIndex >= 0 && meshIndex < 0) {
      const gn = this.binding.gltf?.nodes?.[nodeIndex];
      if (typeof gn?.mesh === 'number') meshIndex = gn.mesh;
      if (!meshName && typeof gn?.name === 'string') meshName = gn.name;
    }

    this.vm.fireOnSelect({
      nodeIndex,
      meshIndex,
      meshName,
      hitPoint,
      normal,
      distance,
    });
    this.syncToThree();
  }

  /** Sends a custom event into `event/receive` nodes in the behavior graph. */
  public sendEvent(
    eventIdOrIndex: string | number,
    values?: Record<string, InteractivityValue>,
  ): void {
    if (this.disposed) return;
    this.vm.receiveCustomEvent(eventIdOrIndex, values);
    this.syncToThree();
  }

  /** Subscribes to `event/send` notifications emitted by the behavior graph. */
  public onEvent(listener: ThreeInteractivityEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Reads a validated RFC 6901 glTF pointer from the underlying VM. */
  public readPointer(pointer: string): InteractivityValue {
    return this.vm.readScenePointer(pointer);
  }

  /** Synchronizes glTF node/material mutations from `InteractivityVM` to Three.js. */
  public syncToThree(): void {
    const gNodes = this.binding.gltf?.nodes;
    if (Array.isArray(gNodes)) {
      for (let i = 0; i < gNodes.length; i++) {
        const gn = gNodes[i];
        const obj = this.binding.nodes[i];
        if (!gn || !obj) continue;
        if (Array.isArray(gn.translation) && gn.translation.length >= 3) {
          obj.position.set(
            gn.translation[0],
            gn.translation[1],
            gn.translation[2],
          );
        }
        if (Array.isArray(gn.rotation) && gn.rotation.length >= 4) {
          obj.quaternion.set(
            gn.rotation[0],
            gn.rotation[1],
            gn.rotation[2],
            gn.rotation[3],
          );
        }
        if (Array.isArray(gn.scale) && gn.scale.length >= 3) {
          obj.scale.set(gn.scale[0], gn.scale[1], gn.scale[2]);
        }
        const vis =
          gn.extensions?.KHR_node_visibility?.visible ?? gn.visible ?? true;
        obj.visible = Boolean(vis);
        if (Array.isArray(gn.weights) && Array.isArray(obj.morphTargetInfluences)) {
          for (let w = 0; w < gn.weights.length; w++) {
            obj.morphTargetInfluences[w] = gn.weights[w];
          }
        }
      }
    }

    const gMats = this.binding.gltf?.materials;
    if (Array.isArray(gMats)) {
      for (let i = 0; i < gMats.length; i++) {
        const gm = gMats[i];
        const mat = this.binding.materials[i];
        if (!gm || !mat) continue;
        const pbr = gm.pbrMetallicRoughness;
        if (pbr) {
          if (
            Array.isArray(pbr.baseColorFactor) &&
            pbr.baseColorFactor.length >= 3 &&
            mat.color
          ) {
            mat.color.setRGB(
              pbr.baseColorFactor[0],
              pbr.baseColorFactor[1],
              pbr.baseColorFactor[2],
            );
            if (pbr.baseColorFactor.length >= 4) {
              const a = pbr.baseColorFactor[3];
              if (mat.opacity !== a) {
                mat.opacity = a;
                if (a < 1 && !mat.transparent) {
                  mat.transparent = true;
                  mat.needsUpdate = true;
                }
              }
            }
          }
          if (typeof pbr.metallicFactor === 'number' && 'metalness' in mat) {
            mat.metalness = pbr.metallicFactor;
          }
          if (typeof pbr.roughnessFactor === 'number' && 'roughness' in mat) {
            mat.roughness = pbr.roughnessFactor;
          }
        }
        if (
          Array.isArray(gm.emissiveFactor) &&
          gm.emissiveFactor.length >= 3 &&
          mat.emissive
        ) {
          mat.emissive.setRGB(
            gm.emissiveFactor[0],
            gm.emissiveFactor[1],
            gm.emissiveFactor[2],
          );
        }
        if (typeof gm.alphaCutoff === 'number' && 'alphaTest' in mat) {
          mat.alphaTest = gm.alphaCutoff;
        }
      }
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.listeners.clear();
    this.activeAction?.stop?.();
    this.activeAction = null;
    if (this.mixer) {
      this.mixer.stopAllAction?.();
      this.mixer.uncacheRoot?.(this.binding.root);
      this.mixer = null;
    }
    this.vm.dispose();
  }
}

/**
 * Extracts and instantiates a `ThreeInteractivityRuntime` from a hydrated scene
 * if `gltf.extensions.KHR_interactivity` is present.
 */
export function createThreeInteractivityRuntime(
  binding: ThreeInteractivityBinding,
): ThreeInteractivityRuntime | null {
  const ext = binding.gltf?.extensions?.KHR_interactivity;
  if (!ext || typeof ext !== 'object') return null;
  const graph: InteractivityGraph | undefined = Array.isArray(ext.graphs)
    ? ext.graphs[ext.graph ?? 0]
    : ext;
  if (!graph || !Array.isArray(graph.nodes)) return null;
  return new ThreeInteractivityRuntime(binding, graph);
}
