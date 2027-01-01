/**
 * @license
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
 *
 * @fileoverview Opt-in Spatial XR Engine plugin for `<three-live>` and
 * `<model-viewer>` (`three-live-xr.min.js`). Attaches stereo WebXR, 6DoF input,
 * spatial traits, `<div slot="spatial">` UI rasterizer, depth occlusion,
 * heightfield physics, hand gestures, desktop XR simulator, AR<->VR transitions,
 * HRTF spatial audio earcons, frame capture, and mobile/headset AR bridges
 * directly to `ThreeLiveElement` via `ThreeLivePlugin`.
 */

import {MODEL_VIEWER_ELEMENT_TAG, PRIMARY_ELEMENT_TAG} from '../brand';
import {mat4Create, mat4Invert} from '../math';
import {
  getSharedRegistry,
  registerPlugin,
  XR_LIVE_AR_SURFACE_Y,
  type ThreeLivePlugin,
} from '../plugin';
import {webxrPlugin} from '../plugins/webxr';
import {WebXRSessionManager} from '../three-xr';
import type {XRCapturedFrame, XRTransitionOptions} from './xr-extras';
import {XRInputManager} from './xr-input';
import {
  launchBestMobileOrHeadsetAR,
  type MobileARLaunchReport,
} from './xr-mobile-bridge';
import type {TouchRay, XRCameraCollisionContext} from './xr-physics';
import {
  getXRExtras,
  onXRExtrasRegistered,
  registerXRExtras,
  type XRExtrasProvider,
} from './xr-registry';
import {
  projectSceneNodeToScreen,
  XRSpatialSlotManager,
  type ProjectedScreenPoint,
  type SpatialPanelHandle,
  type SpatialPanelPose,
  type SpatialPanelSpec,
} from './xr-spatial-slot';
import {getMeshXRTraits, XRTraitSystem, type XRPose6DoF} from './xr-traits';

/** The finger tap behind `hit` in model space, where scene physics runs. */
function touchRay(viewer: any, hit: any): TouchRay | undefined {
  if (!hit?.touchEye || !hit.hitPoint) return undefined;
  const root = viewer.modelRootMatrix;
  const inv = root ? mat4Invert(mat4Create(), root) : null;
  if (root && !inv) return undefined;
  const local = (p: [number, number, number]): [number, number, number] =>
    inv
      ? [0, 1, 2].map(
          (k) => inv[k] * p[0] + inv[4 + k] * p[1] + inv[8 + k] * p[2] + inv[12 + k],
        ) as [number, number, number]
      : p;
  return {eye: local(hit.touchEye), point: local(hit.hitPoint)};
}

registerPlugin(webxrPlugin);

export {registerXRExtras, type XRExtrasProvider};

/** Target WebXR session mode supported by `three-live-xr`. */
export type XRMode = 'ar' | 'vr' | 'inline' | 'auto';
/** Hardware depth buffer occlusion or mesh physics mode. */
export type XRDepthMode = 'occlusion' | 'occlusion-physics' | 'mesh' | 'none';
/** 25-joint hand tracking and gesture recognition mode. */
export type XRHandsMode = 'gestures' | 'joints' | 'pinch' | 'none';
/** Desktop 3D room preview environment preset (not related to `three-live-sim`). */
export type XRSimulatorRoom = 'living-room' | 'office' | 'tabletop' | 'none';
/** Target spatial hardware profile for UI theme scaling. */
export type XRProfile = 'quest3' | 'android-xr' | 'visionos' | 'auto';

function getBoolAttr(el: any, name: string): boolean {
  if (typeof el?.getBoolAttr === 'function') return el.getBoolAttr(name);
  return el?.hasAttribute?.(name) && el.getAttribute(name) !== 'false';
}

function setBoolAttr(el: any, name: string, value: boolean): void {
  if (typeof el?.setBoolAttr === 'function') {
    el.setBoolAttr(name, value);
    return;
  }
  if (value) el?.setAttribute?.(name, '');
  else el?.removeAttribute?.(name);
}

/** Per-element spatial XR state lazily attached to any `<three-live>` / `<model-viewer>` host. */
export class XRHostController {
  public readonly traitSystem = new XRTraitSystem();
  public readonly slotManager = new XRSpatialSlotManager();
  public simulator: any;
  public depthManager: any;
  public physics: any;
  public gestureClassifier: any;
  public transitionController: any;
  public audioController: any;
  public readonly inputManager: XRInputManager;
  private appliedSimulatorRoom = 'none';
  private webmcpRegisteredWith: unknown = null;

  constructor(private readonly host: any) {
    this.applyExtras(getXRExtras());
    this.inputManager = new XRInputManager(
      host,
      this.traitSystem,
      (hit, type, ctx) => {
        const res = this.slotManager.handlePointerInteraction(hit, type, ctx);
        if (
          hit &&
          (type === 'pointerdown' || type === 'click') &&
          getBoolAttr(host, 'sound-feedback')
        ) {
          this.audioController.playEarcon('grab', hit.point);
        }
        return res.captured;
      },
    );
  }

  /**
   * Instantiates (or upgrades) sensor/simulator/physics/transition/audio
   * subsystems from the active `XRExtrasProvider` so late-loaded
   * `three-live-xr-sensors` replaces initial no-op stubs seamlessly.
   */
  public applyExtras(ext: XRExtrasProvider): void {
    const prevViewer = this.getViewer();
    this.depthManager?.dispose?.(prevViewer?.gl);
    this.simulator = ext.createSimulator();
    this.depthManager = ext.createDepthManager();
    this.physics = ext.createPhysics();
    this.gestureClassifier = ext.createGestureClassifier();
    this.transitionController = ext.createTransitionController();
    this.audioController = ext.createAudioController();
    this.appliedSimulatorRoom = 'none';
    this.syncSimulator(this.host.getAttribute?.('xr-simulator') ?? null);
    this.ensureWebMCP(ext);
  }

  public ensureWebMCP(ext: XRExtrasProvider = getXRExtras()): void {
    if (!this.host.hasAttribute?.('webmcp')) return;
    if (this.webmcpRegisteredWith === ext.registerXRLiveWebMCPTools) return;
    this.webmcpRegisteredWith = ext.registerXRLiveWebMCPTools;
    ext.registerXRLiveWebMCPTools(
      this.host,
      () => this.getViewer(),
      () => this.simulator.getHeadPose(),
      this.depthManager,
    );
  }

  public getViewer(customViewer?: any): any {
    return customViewer || this.host._view || this.host.viewer || null;
  }

  public syncSimulator(raw: string | null): void {
    const mode = (raw ?? '').trim().toLowerCase();
    if (mode && mode !== 'none' && mode !== 'false' && mode !== 'off') {
      this.simulator.active = true;
      if (this.appliedSimulatorRoom !== mode) {
        this.simulator.configureRoom(mode);
        this.appliedSimulatorRoom = mode;
      }
    } else {
      this.simulator.active = false;
      this.appliedSimulatorRoom = 'none';
    }
  }

  public hasActiveWork(viewer: any): boolean {
    if (this.simulator?.active) return true;
    if (this.transitionController?.active) return true;
    if (this.slotManager.hasDynamicWork()) return true;
    const meshes: any[] = viewer?.meshes || [];
    for (let i = 0; i < meshes.length; i++) {
      if (meshes[i]?.isSpatialSlot) continue;
      if (getMeshXRTraits(meshes[i])) return true;
    }
    if (typeof this.host?.querySelector === 'function') {
      if (this.host.querySelector('[slot="spatial"]')) return true;
    }
    return false;
  }

  public stepSpatialFrame(
    dt = 1 / 60,
    customViewer?: any,
    xrCameraContext?: XRCameraCollisionContext & {
      headPositionLocal?: [number, number, number];
    },
  ): void {
    if (!(dt > 0)) return;
    const viewer = this.getViewer(customViewer);
    if (!viewer) return;

    this.slotManager.syncSlots(this.host, viewer);

    const baseHeadPose: XRPose6DoF = this.simulator.active
      ? this.simulator.stepLocomotion(dt)
      : this.simulator.getHeadPose();
    const headPose: XRPose6DoF = xrCameraContext?.headPositionLocal
      ? {
          ...baseHeadPose,
          position: xrCameraContext.headPositionLocal,
        }
      : baseHeadPose;

    this.slotManager.updateAnchoredTransforms(viewer, headPose, (mesh) =>
      this.traitSystem.isGrabbing(mesh),
    );

    const handPoses = {
      ...this.inputManager.getHandPoses(),
      ...(this.simulator.active
        ? {
            left: this.simulator.getVirtualHandPose('left'),
            right: this.simulator.getVirtualHandPose('right'),
          }
        : {}),
    };

    const isARSession = Boolean(
      viewer.xrSessionActive && xrCameraContext?.isAR !== false,
    );
    const activeFloorY = isARSession
      ? XR_LIVE_AR_SURFACE_Y
      : this.simulator.room.floorY;
    const activeTableY = isARSession
      ? XR_LIVE_AR_SURFACE_Y
      : this.simulator.room.tableY;

    this.traitSystem.update(
      viewer.meshes || [],
      headPose,
      handPoses,
      dt,
      activeFloorY,
      activeTableY,
    );

    const xrDepth = (this.host.getAttribute?.('xr-depth') as XRDepthMode) || 'none';
    const useDepth =
      xrDepth !== 'none' &&
      Boolean(this.host.checkCapability?.('sensors', 'xrDepth', {dedup: true}));
    const onBounce = (_mesh: any, _speed: number) => {
      if (getBoolAttr(this.host, 'sound-feedback')) {
        this.audioController.playEarcon('bounce');
      }
    };
    if (this.usesScenePhysics(viewer)) {
      this.physics.stepScene(
        viewer.meshes || [],
        dt,
        activeFloorY,
        onBounce,
        (mesh: any) => this.traitSystem.isGrabbing(mesh),
      );
    } else {
      this.physics.step(
        viewer.meshes || [],
        dt,
        useDepth ? this.depthManager : undefined,
        activeFloorY,
        activeTableY,
        onBounce,
        xrCameraContext,
      );
    }

    this.transitionController.step(viewer, dt);
    this.audioController.syncSpatialNodes(viewer.meshes || [], headPose);
  }

  /**
   * Bodies collide with the scene's own meshes, in AR as well as on screen. The
   * room simulator and depth physics supply a floor and furniture instead.
   */
  private usesScenePhysics(viewer: any): boolean {
    const depthPhysics =
      viewer?.xrSessionActive &&
      this.host.getAttribute?.('xr-depth') === 'occlusion-physics';
    return (
      !depthPhysics &&
      !this.simulator?.active &&
      typeof this.physics?.stepScene === 'function'
    );
  }

  public handleMeshSelect(viewer: any, hit: any): void {
    if (!this.usesScenePhysics(viewer)) return;
    const meshes = viewer.meshes || [];
    if (this.physics.impulseOnSelect(meshes, meshes[hit?.meshIndex], touchRay(viewer, hit))) {
      viewer.requestRender?.();
    }
  }

  public handleTapMiss(viewer: any, tap: any): void {
    if (!this.usesScenePhysics(viewer)) return;
    const hitPoint = tap.touchEye.map((v: number, k: number) => v + tap.dir[k]);
    const touch = touchRay(viewer, {touchEye: tap.touchEye, hitPoint});
    if (touch && this.physics.impulseOnSelect(viewer.meshes || [], null, touch)) {
      viewer.requestRender?.();
    }
  }

  public transitionToVR(options?: XRTransitionOptions, customViewer?: any): void {
    const viewer = this.getViewer(customViewer);
    this.transitionController.transitionToVR(viewer, options);
    viewer?.render?.();
  }

  public transitionToAR(options?: XRTransitionOptions, customViewer?: any): void {
    const viewer = this.getViewer(customViewer);
    this.transitionController.transitionToAR(viewer, options);
    viewer?.render?.();
  }

  public async captureViewFrame(
    options?: {
      format?: 'image/jpeg' | 'image/png' | 'image/webp';
      quality?: number;
      includeDepth?: boolean;
    },
    customViewer?: any,
  ): Promise<XRCapturedFrame> {
    const viewer = this.getViewer(customViewer);
    if (!this.host.checkCapability?.('camera', 'captureViewFrame')) {
      throw new Error("Capability 'camera' denied for XR frame capture.");
    }
    const includeDepth =
      Boolean(options?.includeDepth) &&
      Boolean(this.host.checkCapability?.('sensors', 'captureViewFrameDepth'));
    return getXRExtras().captureXRViewFrame(
      viewer,
      this.simulator.getHeadPose(),
      this.depthManager,
      options ? {...options, includeDepth} : undefined,
    );
  }

  public async enterSpatialAR(
    sourceOverride?: any,
    forceFallback?: 'ios-quicklook' | 'android-scene-viewer',
  ): Promise<MobileARLaunchReport> {
    if (
      this.host.activeXRSession &&
      typeof this.host.activeXRSession.isSessionActive === 'function' &&
      this.host.activeXRSession.isSessionActive()
    ) {
      await this.host.activeXRSession.stop().catch(() => {});
      this.host.activeXRSession = null;
    }

    const source =
      sourceOverride ||
      this.host._scene ||
      this.host._glbData ||
      this.host.currentModel;

    if (!source) {
      const err = new Error('No 3D scene is loaded in <three-live>.');
      this.host.showToast?.(err.message, 6000);
      throw err;
    }

    const report = await launchBestMobileOrHeadsetAR(source, {
      element: this.host,
      forceFallback,
      glbUrl:
        typeof this.host.currentModel === 'string'
          ? this.host.currentModel
          : (this.host.getAttribute?.('src') || undefined),
    });

    const viewer = this.getViewer();
    if (report.platform === 'webxr' && viewer) {
      const sessionManager = new WebXRSessionManager({
        arScale: this.host.arScale,
        arPlacement: this.host.arPlacement,
        onExit: () => {
          this.host.activeXRSession = null;
          this.host.dispatchEvent?.(
            new CustomEvent('ar-status', {
              bubbles: true,
              composed: true,
              detail: {status: 'not-presenting'},
            }),
          );
        },
        onError: (err) => {
          this.host.activeXRSession = null;
          this.host.dispatchEvent?.(
            new CustomEvent('ar-status', {
              bubbles: true,
              composed: true,
              detail: {status: 'failed', error: err},
            }),
          );
          this.host.showToast?.(`AR error: ${err.message}`, 6000);
        },
      });
      this.host.activeXRSession = sessionManager;
      try {
        await sessionManager.start(viewer, this.host);
      } catch (err) {
        this.host.activeXRSession = null;
        throw err;
      }
    }
    return report;
  }

  public dispose(): void {
    const viewer = this.getViewer();
    this.slotManager.dispose(viewer?.gl);
    this.depthManager.dispose(viewer?.gl);
  }
}

const hostControllers = new WeakMap<object, XRHostController>();
const liveControllers = new Set<XRHostController>();
const lastXRFrameTimes = new WeakMap<object, number>();
const screenSelectSessions = new WeakSet<object>();

onXRExtrasRegistered((provider) => {
  for (const ctrl of liveControllers) {
    ctrl.applyExtras(provider);
  }
});

/** Returns (or lazily creates) the `XRHostController` attached to a `<three-live>` element. */
export function getXRHostController(host: object): XRHostController {
  let ctrl = hostControllers.get(host);
  if (!ctrl) {
    ctrl = new XRHostController(host);
    hostControllers.set(host, ctrl);
    liveControllers.add(ctrl);
  }
  return ctrl;
}

function resolveXRHost(viewer: any): {host: any; ctrl: XRHostController} | null {
  const host = viewer?.container;
  if (!host || typeof host !== 'object') return null;
  const ctrl = hostControllers.get(host);
  return ctrl ? {host, ctrl} : null;
}

/**
 * Opt-in `three-live-xr` plugin attaching spatial WebXR, 6DoF input, traits,
 * `<div slot="spatial">`, depth occlusion, physics, hand gestures, simulator,
 * transitions, spatial audio, frame capture, and mobile AR bridges to `<three-live>`.
 */
export const xrEnginePlugin: ThreeLivePlugin = {
  name: 'three-live-xr-engine',

  observedAttributes: [
    'xr-mode',
    'xr-depth',
    'xr-hands',
    'xr-simulator',
    'xr-profile',
    'xr-environment',
    'sound-feedback',
    'shared-room-voice',
    'webmcp',
    'webmcp-allow-depth',
    'webmcp-omit-pose',
  ],

  elementProperties: {
    traitSystem: {
      get(this: any) {
        return getXRHostController(this).traitSystem;
      },
    },
    slotManager: {
      get(this: any) {
        return getXRHostController(this).slotManager;
      },
    },
    simulator: {
      get(this: any) {
        return getXRHostController(this).simulator;
      },
    },
    depthManager: {
      get(this: any) {
        return getXRHostController(this).depthManager;
      },
    },
    physics: {
      get(this: any) {
        return getXRHostController(this).physics;
      },
    },
    gestureClassifier: {
      get(this: any) {
        return getXRHostController(this).gestureClassifier;
      },
    },
    transitionController: {
      get(this: any) {
        return getXRHostController(this).transitionController;
      },
    },
    audioController: {
      get(this: any) {
        return getXRHostController(this).audioController;
      },
    },
    inputManager: {
      get(this: any) {
        return getXRHostController(this).inputManager;
      },
    },
    xrMode: {
      get(this: any): XRMode {
        return (this.getAttribute?.('xr-mode') as XRMode) || 'auto';
      },
      set(this: any, value: XRMode) {
        this.setAttribute?.('xr-mode', value);
      },
    },
    xrDepth: {
      get(this: any): XRDepthMode {
        return (this.getAttribute?.('xr-depth') as XRDepthMode) || 'none';
      },
      set(this: any, value: XRDepthMode) {
        this.setAttribute?.('xr-depth', value);
      },
    },
    xrHands: {
      get(this: any): XRHandsMode {
        return (this.getAttribute?.('xr-hands') as XRHandsMode) || 'none';
      },
      set(this: any, value: XRHandsMode) {
        this.setAttribute?.('xr-hands', value);
      },
    },
    xrSimulator: {
      get(this: any): XRSimulatorRoom {
        const raw = (this.getAttribute?.('xr-simulator') ?? '')
          .trim()
          .toLowerCase();
        if (!raw || raw === 'none' || raw === 'false' || raw === 'off') {
          return 'none';
        }
        return raw as XRSimulatorRoom;
      },
      set(this: any, value: XRSimulatorRoom) {
        const ctrl = getXRHostController(this);
        if (value === null || value === undefined || value === 'none') {
          this.setAttribute?.('xr-simulator', 'none');
          ctrl.syncSimulator('none');
        } else {
          this.setAttribute?.('xr-simulator', value);
          ctrl.syncSimulator(value);
        }
      },
    },
    xrProfile: {
      get(this: any): XRProfile {
        return (this.getAttribute?.('xr-profile') as XRProfile) || 'auto';
      },
      set(this: any, value: XRProfile) {
        this.setAttribute?.('xr-profile', value);
      },
    },
    xrEnvironment: {
      get(this: any): boolean {
        return getBoolAttr(this, 'xr-environment');
      },
      set(this: any, value: boolean) {
        setBoolAttr(this, 'xr-environment', Boolean(value));
      },
    },
    soundFeedback: {
      get(this: any): boolean {
        return getBoolAttr(this, 'sound-feedback');
      },
      set(this: any, value: boolean) {
        setBoolAttr(this, 'sound-feedback', value);
      },
    },
    sharedRoomVoice: {
      get(this: any): boolean {
        return getBoolAttr(this, 'shared-room-voice');
      },
      set(this: any, value: boolean) {
        setBoolAttr(this, 'shared-room-voice', value);
      },
    },
    webmcpAllowDepth: {
      get(this: any): boolean {
        return getBoolAttr(this, 'webmcp-allow-depth');
      },
      set(this: any, value: boolean) {
        setBoolAttr(this, 'webmcp-allow-depth', value);
      },
    },
    webmcpOmitPose: {
      get(this: any): boolean {
        return getBoolAttr(this, 'webmcp-omit-pose');
      },
      set(this: any, value: boolean) {
        setBoolAttr(this, 'webmcp-omit-pose', value);
      },
    },
    stepSpatialFrame: {
      writable: true,
      value(
        this: any,
        dt?: number,
        customViewer?: any,
        xrCameraContext?: XRCameraCollisionContext & {
          headPositionLocal?: [number, number, number];
        },
      ) {
        return getXRHostController(this).stepSpatialFrame(
          dt,
          customViewer,
          xrCameraContext,
        );
      },
    },
    transitionToVR: {
      writable: true,
      value(this: any, options?: XRTransitionOptions, customViewer?: any) {
        return getXRHostController(this).transitionToVR(options, customViewer);
      },
    },
    transitionToAR: {
      writable: true,
      value(this: any, options?: XRTransitionOptions, customViewer?: any) {
        return getXRHostController(this).transitionToAR(options, customViewer);
      },
    },
    captureViewFrame: {
      writable: true,
      value(
        this: any,
        options?: {
          format?: 'image/jpeg' | 'image/png' | 'image/webp';
          quality?: number;
          includeDepth?: boolean;
        },
        customViewer?: any,
      ) {
        return getXRHostController(this).captureViewFrame(
          options,
          customViewer,
        );
      },
    },
    enterSpatialAR: {
      writable: true,
      value(
        this: any,
        sourceOverride?: any,
        forceFallback?: 'ios-quicklook' | 'android-scene-viewer',
      ) {
        return getXRHostController(this).enterSpatialAR(
          sourceOverride,
          forceFallback,
        );
      },
    },
    mountSpatialPanel: {
      writable: true,
      value(
        this: any,
        spec: SpatialPanelSpec,
        element: HTMLElement,
        customViewer?: any,
      ): SpatialPanelHandle {
        const ctrl = getXRHostController(this);
        ctrl.slotManager.onPanelTraitsChanged = (mesh) =>
          ctrl.traitSystem.clearFollowOffset(mesh);
        return ctrl.slotManager.mountPanel(
          spec,
          element,
          ctrl.getViewer(customViewer),
        );
      },
    },
    updateSpatialPanel: {
      writable: true,
      value(
        this: any,
        id: string,
        patch: Partial<Omit<SpatialPanelSpec, 'id'>>,
        customViewer?: any,
      ): boolean {
        const ctrl = getXRHostController(this);
        ctrl.slotManager.onPanelTraitsChanged = (mesh) =>
          ctrl.traitSystem.clearFollowOffset(mesh);
        return ctrl.slotManager.updatePanel(
          id,
          patch,
          ctrl.getViewer(customViewer),
        );
      },
    },
    unmountSpatialPanel: {
      writable: true,
      value(this: any, id: string, customViewer?: any): boolean {
        const ctrl = getXRHostController(this);
        return ctrl.slotManager.unmountPanel(id, ctrl.getViewer(customViewer));
      },
    },
    getSpatialPanels: {
      writable: true,
      value(this: any) {
        return getXRHostController(this).slotManager.listPanels();
      },
    },
    getSpatialPanelPose: {
      writable: true,
      value(this: any, id: string): SpatialPanelPose | null {
        return getXRHostController(this).slotManager.getPanelPose(id);
      },
    },
    projectNodeToScreen: {
      writable: true,
      value(
        this: any,
        nodeName: string,
        offset?: [number, number, number],
        customViewer?: any,
      ): ProjectedScreenPoint | null {
        const ctrl = getXRHostController(this);
        return projectSceneNodeToScreen(
          ctrl.getViewer(customViewer),
          nodeName,
          offset,
        );
      },
    },
  },

  onElementConnected(element: any): void {
    const ctrl = getXRHostController(element);
    ctrl.syncSimulator(element.getAttribute?.('xr-simulator') ?? null);
    ctrl.ensureWebMCP();
  },

  onAttributeChanged(
    element: any,
    name: string,
    oldVal: string | null,
    newVal: string | null,
  ): void {
    if (oldVal === newVal) return;
    const ctrl = getXRHostController(element);
    if (name === 'xr-simulator') {
      ctrl.syncSimulator(newVal);
      ctrl.getViewer()?.render?.();
    } else if (name === 'xr-depth') {
      const mode = (newVal ?? '').trim().toLowerCase();
      if (!mode || mode === 'none') {
        ctrl.depthManager.clearSessionDepth?.(ctrl.getViewer());
        ctrl.getViewer()?.render?.();
      }
    } else if (name === 'webmcp' && newVal !== null) {
      ctrl.ensureWebMCP();
    }
  },

  onElementDisconnected(element: any): void {
    const ctrl = hostControllers.get(element);
    if (ctrl) {
      ctrl.dispose();
      hostControllers.delete(element);
      liveControllers.delete(ctrl);
    }
  },

  onConfigureXRSessionInit(element: any, sessionInit: any): void {
    if (!element) return;
    const ctrl = getXRHostController(element);
    const xrDepth = (element.getAttribute?.('xr-depth') as XRDepthMode) || 'none';
    const xrHands = (element.getAttribute?.('xr-hands') as XRHandsMode) || 'none';
    if (
      xrDepth !== 'none' &&
      element.checkCapability?.('sensors', 'xrDepth', {dedup: true})
    ) {
      ctrl.depthManager.configureSessionInit(sessionInit, xrDepth);
    }
    if (
      xrHands !== 'none' &&
      element.checkCapability?.('sensors', 'xrHands', {dedup: true})
    ) {
      const optional = new Set<string>(sessionInit.optionalFeatures || []);
      optional.add('hand-tracking');
      sessionInit.optionalFeatures = Array.from(optional);
    }
    if (
      typeof (globalThis as any)?.XRWebGLBinding?.prototype?.createQuadLayer ===
      'function'
    ) {
      const optional = new Set<string>(sessionInit.optionalFeatures || []);
      optional.add('layers');
      sessionInit.optionalFeatures = Array.from(optional);
    }
  },

  onXRFrame(viewer: any, session: any, frame: any, refSpace: any): void {
    const host = viewer?.container;
    if (!host || typeof host !== 'object') return;
    const ctrl = getXRHostController(host);
    if (session && !screenSelectSessions.has(session)) {
      screenSelectSessions.add(session);
      session.addEventListener?.('select', (e: any) =>
        ctrl.inputManager.handleScreenSelect(viewer, e, refSpace),
      );
      session.addEventListener?.('visibilitychange', () => {
        if (session.visibilityState === 'hidden') {
          ctrl.inputManager.cancelActiveSelects(viewer, 'session-hidden');
        }
      });
      session.addEventListener?.('inputsourceschange', (e: any) =>
        ctrl.inputManager.handleInputSourcesChange(viewer, e),
      );
    }

    const now =
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    const prev = lastXRFrameTimes.get(viewer) || 0;
    lastXRFrameTimes.set(viewer, now);
    const dt =
      prev > 0
        ? Math.min(Math.max((now - prev) / 1000, 1 / 120), 0.05)
        : 1 / 72;

    const xrDepth = (host.getAttribute?.('xr-depth') as XRDepthMode) || 'none';
    const xrHands = (host.getAttribute?.('xr-hands') as XRHandsMode) || 'none';
    const allowDepth =
      xrDepth !== 'none' &&
      Boolean(host.checkCapability?.('sensors', 'xrDepth', {dedup: true}));
    const viewerPose = frame?.getViewerPose?.(refSpace);
    const firstView = viewerPose?.views?.[0];
    if (firstView) {
      ctrl.depthManager.updateFromXRFrame(viewer, frame, firstView, allowDepth);
    }
    viewer.onBeforeRenderXRView = (xrView: any) => {
      ctrl.depthManager.updateFromXRFrame(viewer, frame, xrView, allowDepth);
    };
    const allowHands =
      xrHands !== 'none' &&
      Boolean(host.checkCapability?.('sensors', 'xrHands', {dedup: true}));
    ctrl.inputManager.processXRFrame(
      viewer,
      session,
      frame,
      refSpace,
      allowHands,
      dt,
    );
    if (allowHands) {
      ctrl.gestureClassifier.processXRFrame(host, session, frame, refSpace);
    }

    let headPositionLocal: [number, number, number] | undefined;
    const camPos = firstView?.transform?.position;
    const rm = viewer?.modelRootMatrix as Float32Array | undefined;
    if (camPos && rm && rm.length === 16) {
      const s2 = rm[0] * rm[0] + rm[1] * rm[1] + rm[2] * rm[2];
      if (s2 > 1e-6) {
        const dx = camPos.x - rm[12];
        const dy = camPos.y - rm[13];
        const dz = camPos.z - rm[14];
        headPositionLocal = [
          (rm[0] * dx + rm[1] * dy + rm[2] * dz) / s2,
          (rm[4] * dx + rm[5] * dy + rm[6] * dz) / s2,
          (rm[8] * dx + rm[9] * dy + rm[10] * dz) / s2,
        ];
      }
    }

    ctrl.stepSpatialFrame(dt, viewer, {
      modelRootMatrix: rm || null,
      viewMatrix: firstView?.transform?.inverse?.matrix || null,
      projMatrix: firstView?.projectionMatrix || null,
      isAR: session?.environmentBlendMode !== 'opaque',
      headPositionLocal,
    });
    ctrl.slotManager.syncQuadLayers(viewer, session, frame, refSpace);
  },

  onTapMiss(viewer: any, tap: any): void {
    resolveXRHost(viewer)?.ctrl.handleTapMiss(viewer, tap);
  },

  onMeshSelect(viewer: any, hit: any): void {
    resolveXRHost(viewer)?.ctrl.handleMeshSelect(viewer, hit);
  },

  onUpdate(viewer: any, dt: number): void {
    if (viewer?.xrSessionActive) return;
    const entry = resolveXRHost(viewer);
    if (entry && entry.ctrl.hasActiveWork(viewer)) {
      entry.ctrl.stepSpatialFrame(dt, viewer);
    }
  },

  needsContinuousFrame(viewer: any): boolean {
    const entry = resolveXRHost(viewer);
    return Boolean(entry && entry.ctrl.hasActiveWork(viewer));
  },

  onXRSessionEnd(viewer: any): void {
    if (viewer && typeof viewer === 'object') {
      lastXRFrameTimes.delete(viewer);
      viewer.onBeforeRenderXRView = undefined;
      if (viewer.xrDepthState) {
        viewer.xrDepthState.enabled = false;
      }
    }
    const entry = resolveXRHost(viewer);
    entry?.ctrl.inputManager?.cancelActiveSelects?.(viewer, 'session-end');
    entry?.ctrl.slotManager?.clearQuadLayers?.();
    entry?.ctrl.depthManager?.clearSessionDepth?.(viewer);
  },
};

registerPlugin(xrEnginePlugin);

// Wire built-in AR button (`el.activateAR()`) to delegate to `enterSpatialAR()`
// so mobile/headset AR bridges work seamlessly even
// when paired with `three-live-viewer.min.js`.
{
  const reg = getSharedRegistry();
  const prevAR = reg.arProvider;
  reg.arProvider = {
    async activateAR(options: any) {
      const el = options?.element;
      if (el && typeof el.enterSpatialAR === 'function') {
        try {
          const report = await el.enterSpatialAR(options?.model);
          const mode =
            report.platform === 'ios-quicklook'
              ? 'quick-look'
              : report.platform === 'android-scene-viewer'
                ? 'scene-viewer'
                : 'webxr';
          return {
            mode,
            success: report.platform !== 'simulator',
            session: el.activeXRSession || undefined,
          };
        } catch (err: any) {
          return {
            mode: 'webxr',
            success: false,
            error: err instanceof Error ? err : new Error(String(err)),
          };
        }
      }
      if (prevAR) return prevAR.activateAR(options);
      return {
        mode: null,
        success: false,
        error: new Error('No <three-live> element available for spatial AR.'),
      };
    },
    createUSDZBlob: prevAR?.createUSDZBlob,
  };
}

// Attach to any `<three-live>` / `<model-viewer>` elements already connected
// when `three-live-xr` loads after the core bundle.
if (
  typeof document !== 'undefined' &&
  typeof document.querySelectorAll === 'function'
) {
  for (const el of Array.from(
    document.querySelectorAll(`${PRIMARY_ELEMENT_TAG}, ${MODEL_VIEWER_ELEMENT_TAG}`),
  )) {
    if (el.isConnected) xrEnginePlugin.onElementConnected?.(el);
  }
}

const BaseHTMLElement: typeof HTMLElement =
  typeof HTMLElement !== 'undefined'
    ? HTMLElement
    : (class {} as unknown as typeof HTMLElement);

/**
 * `<xr-anchor>` Child Element for declarative spatial placement (table, floor, wall, ceiling, hand).
 */
export class XRAnchorElement extends BaseHTMLElement {
  static get observedAttributes(): string[] {
    return ['surface', 'magnetic', 'offset'];
  }

  get surface(): string {
    return this.getAttribute('surface') || 'floor';
  }

  set surface(val: string) {
    this.setAttribute('surface', val);
  }

  get magnetic(): boolean {
    return (
      this.hasAttribute('magnetic') && this.getAttribute('magnetic') !== 'false'
    );
  }

  set magnetic(val: boolean) {
    if (val) {
      this.setAttribute('magnetic', '');
    } else {
      this.removeAttribute('magnetic');
    }
  }
}

if (typeof customElements !== 'undefined' && !customElements.get('xr-anchor')) {
  customElements.define('xr-anchor', XRAnchorElement);
}
