/*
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

import Foundation
import XCTest

@testable import ThreeLiveCompiler
@testable import ThreeLiveRuntime

final class OrbitControlsBloomTests: XCTestCase {

  private static let c5Script = """
    const renderer = new THREE.WebGLRenderer();
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({
        color: 0x3b82f6,
        emissive: 0x38bdf8,
        emissiveIntensity: 1.8,
      })
    );
    scene.add(box);

    camera.position.set(0, 2, 5);
    const controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 1, 0);
    controls.minAzimuthAngle = -1.25;
    controls.maxAzimuthAngle = 1.25;
    controls.minPolarAngle = 0.25;
    controls.maxPolarAngle = 1.5;
    controls.minDistance = 2;
    controls.maxDistance = 10;
    controls.autoRotate = true;
    controls.autoRotateSpeed = 2.0;
    controls.enablePan = false;
    controls.enableZoom = false;
    controls.update();

    const composer = new THREE.EffectComposer(renderer);
    composer.addPass(new THREE.RenderPass(scene, camera));
    const bloomPass = new THREE.UnrealBloomPass(new THREE.Vector2(512, 512), 1.35, 0.65, 0.72);
    composer.addPass(bloomPass);
    composer.render();
    """

  func testCompileOrbitControlsAndBloomLowering() async throws {
    let glb = try await ThreeCompiler.compile(Self.c5Script)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))

    let camOpts = try XCTUnwrap(session.sceneCameraOptions)
    XCTAssertEqual(camOpts.cameraTarget, "0m 1m 0m")
    XCTAssertEqual(camOpts.minCameraOrbit, "-1.25rad 0.25rad 2m")
    XCTAssertEqual(camOpts.maxCameraOrbit, "1.25rad 1.5rad 10m")
    XCTAssertEqual(camOpts.autoRotate, true)
    XCTAssertEqual(camOpts.rotationPerSecond, "12deg")
    XCTAssertEqual(camOpts.disablePan, true)
    XCTAssertEqual(camOpts.disableZoom, true)

    let bloom = try XCTUnwrap(session.sceneBloom)
    XCTAssertTrue(bloom.enabled)
    XCTAssertEqual(bloom.strength, 1.35, accuracy: 0.001)
    XCTAssertEqual(bloom.threshold, 0.72, accuracy: 0.001)
    XCTAssertEqual(bloom.radius, 0.65, accuracy: 0.001)

    // Apply scene defaults to XROrbitCameraState and verify disableZoom / disablePan / autoRotate
    var cam = XROrbitCameraState()
    cam.setBounds(center: SIMD3<Double>(0, 0, 0), radius: 1.0)
    cam.apply(try XCTUnwrap(session.resolvedCameraOptions()))
    cam.snap()
    XCTAssertTrue(cam.disablePan)
    XCTAssertTrue(cam.disableZoom)
    XCTAssertTrue(cam.hasCustomTarget)
    XCTAssertEqual(cam.turntablePivot.y, 1.0, accuracy: 1e-6)

    let distBefore = cam.distance
    cam.pinch(scale: 2.0, now: 1.0)
    cam.zoom(steps: 3.0, now: 1.0)
    cam.snap()
    XCTAssertEqual(cam.distance, distBefore, accuracy: 1e-6)

    // Partial host override (only cameraOrbit set) inherits scene booleans & limits
    let partialHost = XRCameraOptions(cameraOrbit: "30deg 75deg 3m")
    let mergedPartial = try XCTUnwrap(session.resolvedCameraOptions(host: partialHost))
    XCTAssertEqual(mergedPartial.cameraOrbit, "30deg 75deg 3m")
    XCTAssertEqual(mergedPartial.cameraTarget, "0m 1m 0m")
    XCTAssertTrue(mergedPartial.autoRotate)
    XCTAssertTrue(mergedPartial.disablePan)
    XCTAssertTrue(mergedPartial.disableZoom)

    // Explicit host override precedence
    let hostOverride = XRCameraOptions(
      cameraTarget: "2m 0m 0m",
      autoRotate: false,
      disablePan: false,
      disableZoom: false
    )
    let merged = try XCTUnwrap(session.resolvedCameraOptions(host: hostOverride))
    XCTAssertEqual(merged.cameraTarget, "2m 0m 0m")
    XCTAssertEqual(merged.minCameraOrbit, "-1.25rad 0.25rad 2m")
    XCTAssertEqual(merged.maxCameraOrbit, "1.25rad 1.5rad 10m")
    XCTAssertFalse(merged.autoRotate)
    XCTAssertFalse(merged.disablePan)
    XCTAssertFalse(merged.disableZoom)

    cam.apply(merged)
    cam.snap()
    let distMerged = cam.distance
    cam.zoom(steps: 2.0, now: 2.0)
    cam.snap()
    XCTAssertLessThan(cam.distance, distMerged)

    // USDZ root customData mirrors cameraOptions & bloom
    let usdz = try await ThreeCompiler.compileUSDZ(Self.c5Script)
    let usdzText = String(decoding: usdz, as: UTF8.self)
    XCTAssertTrue(usdzText.contains("dictionary threeLive"))
    XCTAssertTrue(usdzText.contains("string cameraTarget = \"0m 1m 0m\""))
    XCTAssertTrue(usdzText.contains("bool disableZoom = 1"))
    XCTAssertTrue(usdzText.contains("dictionary bloom"))
  }

  func testRejectsUnsupportedControlsAndComposerCallsWithTL111() async {
    let invalidScripts = [
      "const c = new THREE.OrbitControls(camera, {}); c.addEventListener('change', () => {});",
      "const c = new THREE.OrbitControls(camera, {}); c.listenToKeyEvents(window);",
      "const comp = new THREE.EffectComposer(new THREE.WebGLRenderer()); comp.addPass({ custom: true });",
      "new THREE.GLTFLoader();",
      "new THREE.PMREMGenerator(new THREE.WebGLRenderer());",
    ]
    for script in invalidScripts {
      do {
        _ = try await ThreeCompiler.compile(script)
        XCTFail("Expected TL111 error for script: \(script)")
      } catch {
        XCTAssertTrue(
          String(describing: error).contains("TL111"),
          "Expected TL111 diagnostic for script '\(script)', got: \(error)"
        )
      }
    }
  }

  func testOrbitKeyboardPanDollyAndModifierGuard() {
    var cam = XROrbitCameraState()
    cam.setBounds(center: SIMD3<Double>(0, 0, 0), radius: 10.0)
    cam.apply(XRCameraOptions(cameraOrbit: "0deg 90deg 6m", cameraControls: true))
    cam.snap()

    var kb = XROrbitKeyboardController()

    // W dollies closer, S dollies farther
    let dist0 = cam.distance
    XCTAssertTrue(kb.handleKey("KeyW", down: true, orbit: &cam, viewHeight: 600, now: 1.0))
    XCTAssertTrue(kb.step(dt: 0.1, orbit: &cam, viewHeight: 600, now: 1.1))
    cam.snap()
    let distAfterW = cam.distance
    XCTAssertLessThan(distAfterW, dist0 - 0.1)
    XCTAssertTrue(kb.handleKey("KeyW", down: false, orbit: &cam, viewHeight: 600, now: 1.2))
    XCTAssertFalse(kb.hasHeldKeys)

    XCTAssertTrue(kb.handleKey("KeyS", down: true, orbit: &cam, viewHeight: 600, now: 1.3))
    XCTAssertTrue(kb.step(dt: 0.1, orbit: &cam, viewHeight: 600, now: 1.4))
    cam.snap()
    XCTAssertGreaterThan(cam.distance, distAfterW + 0.1)
    kb.handleKey("KeyS", down: false, orbit: &cam, viewHeight: 600, now: 1.5)

    // D/A pan +X/-X, E/Q pan +Y/-Y
    kb.handleKey("KeyD", down: true, orbit: &cam, viewHeight: 600, now: 2.0)
    kb.step(dt: 0.1, orbit: &cam, viewHeight: 600, now: 2.1)
    let xAfterD = cam.target.x
    XCTAssertGreaterThan(xAfterD, 0.05)
    kb.handleKey("KeyD", down: false, orbit: &cam, viewHeight: 600, now: 2.2)

    kb.handleKey("KeyA", down: true, orbit: &cam, viewHeight: 600, now: 2.3)
    kb.step(dt: 0.1, orbit: &cam, viewHeight: 600, now: 2.4)
    kb.step(dt: 0.1, orbit: &cam, viewHeight: 600, now: 2.5)
    XCTAssertLessThan(cam.target.x, xAfterD - 0.05)
    kb.handleKey("KeyA", down: false, orbit: &cam, viewHeight: 600, now: 2.6)

    kb.handleKey("KeyE", down: true, orbit: &cam, viewHeight: 600, now: 2.7)
    kb.step(dt: 0.1, orbit: &cam, viewHeight: 600, now: 2.8)
    let yAfterE = cam.target.y
    XCTAssertGreaterThan(yAfterE, 0.05)
    kb.handleKey("KeyE", down: false, orbit: &cam, viewHeight: 600, now: 2.9)

    kb.handleKey("KeyQ", down: true, orbit: &cam, viewHeight: 600, now: 3.0)
    kb.step(dt: 0.1, orbit: &cam, viewHeight: 600, now: 3.1)
    kb.step(dt: 0.1, orbit: &cam, viewHeight: 600, now: 3.2)
    XCTAssertLessThan(cam.target.y, yAfterE - 0.05)
    kb.handleKey("KeyQ", down: false, orbit: &cam, viewHeight: 600, now: 3.3)

    // Shift boosts speed (2.5x) and Alt slows precision (0.35x)
    cam.resetCamera()
    cam.snap()
    let baseDist = cam.distance
    kb.handleKey("KeyW", down: true, orbit: &cam, viewHeight: 600, now: 4.0)
    kb.step(dt: 0.05, orbit: &cam, viewHeight: 600, now: 4.05)
    cam.snap()
    let normalRatio = cam.distance / baseDist
    kb.clearKeys()

    cam.resetCamera()
    cam.snap()
    kb.handleKey("KeyW", down: true, shift: true, orbit: &cam, viewHeight: 600, now: 4.1)
    kb.step(dt: 0.05, orbit: &cam, viewHeight: 600, now: 4.15)
    cam.snap()
    let shiftRatio = cam.distance / baseDist
    kb.clearKeys()
    XCTAssertLessThan(shiftRatio, normalRatio)

    cam.resetCamera()
    cam.snap()
    kb.handleKey("KeyW", down: true, alt: true, orbit: &cam, viewHeight: 600, now: 4.2)
    kb.step(dt: 0.05, orbit: &cam, viewHeight: 600, now: 4.25)
    cam.snap()
    let altRatio = cam.distance / baseDist
    kb.clearKeys()
    XCTAssertGreaterThan(altRatio, normalRatio)
    XCTAssertLessThan(altRatio, 1.0)

    // Arrows orbit (+/-15 deg), Alt+Arrows fine-orbit (+/-5 deg), Shift+Arrows pan
    cam.resetCamera()
    cam.snap()
    let th0 = cam.theta
    XCTAssertTrue(kb.handleKey("ArrowRight", down: true, orbit: &cam, viewHeight: 600, now: 5.0))
    cam.snap()
    XCTAssertEqual((cam.theta - th0) * 180 / .pi, 15.0, accuracy: 0.1)

    XCTAssertTrue(
      kb.handleKey("ArrowLeft", down: true, alt: true, orbit: &cam, viewHeight: 600, now: 5.1))
    cam.snap()
    XCTAssertEqual((cam.theta - th0) * 180 / .pi, 10.0, accuracy: 0.1)

    let thBeforeShift = cam.theta
    let txBeforeShift = cam.target.x
    XCTAssertTrue(
      kb.handleKey("ArrowRight", down: true, shift: true, orbit: &cam, viewHeight: 600, now: 5.2))
    cam.snap()
    XCTAssertEqual(cam.theta, thBeforeShift, accuracy: 1e-6)
    XCTAssertNotEqual(cam.target.x, txBeforeShift)

    // Command (meta) / Control / Alt+R combos are strictly ignored (e.g. Cmd+Shift+R)
    let thSnap = cam.theta
    let distSnap = cam.distance
    XCTAssertFalse(
      kb.handleKey(
        "KeyR", down: true, shift: true, meta: true, orbit: &cam, viewHeight: 600, now: 6.0))
    XCTAssertFalse(
      kb.handleKey("KeyR", down: true, ctrl: true, orbit: &cam, viewHeight: 600, now: 6.1))
    XCTAssertFalse(
      kb.handleKey("KeyR", down: true, alt: true, orbit: &cam, viewHeight: 600, now: 6.2))
    XCTAssertFalse(
      kb.handleKey("Equal", down: true, meta: true, orbit: &cam, viewHeight: 600, now: 6.3))
    XCTAssertFalse(
      kb.handleKey("KeyW", down: true, meta: true, orbit: &cam, viewHeight: 600, now: 6.4))
    cam.snap()
    XCTAssertEqual(cam.theta, thSnap, accuracy: 1e-6)
    XCTAssertEqual(cam.distance, distSnap, accuracy: 1e-6)
    XCTAssertFalse(kb.hasHeldKeys)

    // Bare R resets camera
    XCTAssertTrue(kb.handleKey("KeyR", down: true, orbit: &cam, viewHeight: 600, now: 6.5))
    cam.snap()
    XCTAssertEqual(cam.theta, 0.0, accuracy: 1e-4)

    // disablePan & disableZoom enforcement
    cam.apply(XRCameraOptions(cameraOrbit: "0deg 90deg 6m", cameraControls: true, disablePan: true))
    XCTAssertFalse(kb.handleKey("KeyD", down: true, orbit: &cam, viewHeight: 600, now: 7.0))
    XCTAssertFalse(
      kb.handleKey("ArrowRight", down: true, shift: true, orbit: &cam, viewHeight: 600, now: 7.1))

    cam.apply(
      XRCameraOptions(
        cameraOrbit: "0deg 90deg 6m",
        cameraControls: true,
        disablePan: false,
        disableZoom: true
      ))
    cam.snap()
    let distLocked = cam.distance
    XCTAssertFalse(kb.handleKey("KeyW", down: true, orbit: &cam, viewHeight: 600, now: 7.2))
    XCTAssertFalse(kb.handleKey("Equal", down: true, orbit: &cam, viewHeight: 600, now: 7.3))
    cam.nudgeOrbit(dThetaDeg: 0, dPhiDeg: 0, distanceScale: 0.5, now: 7.4)
    cam.snap()
    XCTAssertEqual(cam.distance, distLocked, accuracy: 1e-6)
  }

  func testSceneThreeLiveDefaultsSanitizationAndFovReset() async throws {
    let script = """
      scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
      scene.userData.threeLive = {
        title: "Modern Residence",
        subtitle: "San Francisco, CA",
        buildCmd: "rm -rf /",
        photorealApiKey: "sk-secret",
        cameraOptions: {
          cameraOrbit: "30deg 88.5deg 23.1m",
          cameraTarget: "-0.5m 3.2m 3.5m",
          fieldOfView: "38deg",
          minFieldOfView: "12deg",
          maxFieldOfView: "60deg",
        },
        viewer: {
          toneMapping: "aces",
          exposure: "auto",
          ambientOcclusion: "gtao",
          maxActiveLocalLights: 44,
          evilKey: "drop",
        },
      };
      """
    let glb = try await ThreeCompiler.compile(script)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    let tl = try XCTUnwrap(session.sceneThreeLive)
    XCTAssertEqual(tl.title, "Modern Residence")
    XCTAssertEqual(tl.subtitle, "San Francisco, CA")
    XCTAssertEqual(tl.viewer?["toneMapping"], .string("aces"))
    XCTAssertEqual(tl.viewer?["exposure"], .string("auto"))
    XCTAssertEqual(tl.viewer?["ambientOcclusion"], .string("gtao"))
    XCTAssertEqual(tl.viewer?["maxActiveLocalLights"], .number(44))
    XCTAssertNil(tl.viewer?["evilKey"])

    let camOpts = try XCTUnwrap(session.sceneCameraOptions)
    XCTAssertEqual(camOpts.cameraOrbit, "30deg 88.5deg 23.1m")
    XCTAssertEqual(camOpts.fieldOfView, "38deg")
    XCTAssertEqual(camOpts.minFieldOfView, "12deg")
    XCTAssertEqual(camOpts.maxFieldOfView, "60deg")

    var cam = XROrbitCameraState()
    cam.setBounds(center: SIMD3<Double>(0, 0, 0), radius: 5.0)
    cam.apply(try XCTUnwrap(session.resolvedCameraOptions()))
    cam.snap()
    XCTAssertEqual(cam.fieldOfViewDeg, 38, accuracy: 1e-6)
    XCTAssertEqual(cam.maximumFieldOfViewDeg, 60, accuracy: 1e-6)
    cam.zoom(steps: 2.0, now: 1.0)
    cam.resetCamera()
    XCTAssertEqual(cam.fieldOfViewDeg, 38, accuracy: 1e-6)
    XCTAssertEqual(cam.maximumFieldOfViewDeg, 60, accuracy: 1e-6)

    // Host override wins on overlapping fields while inheriting unset scene defaults.
    let overridden = try XCTUnwrap(
      session.resolvedCameraOptions(host: XRCameraOptions(fieldOfView: "45deg")))
    XCTAssertEqual(overridden.fieldOfView, "45deg")
    XCTAssertEqual(overridden.cameraOrbit, "30deg 88.5deg 23.1m")
    XCTAssertEqual(overridden.maxFieldOfView, "60deg")
  }
}
