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
}
