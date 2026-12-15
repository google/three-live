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

final class CallbackTracerParityTests: XCTestCase {

  private static let c6Script = """
    const lampMat = new THREE.MeshStandardMaterial({ color: 0xff0000 });
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.4, 8, 8), lampMat);
    lamp.name = 'Lamp';
    scene.add(lamp);

    let colorIdx = 0;
    const palette = [0xff0000, 0x00ff00, 0x0000ff];
    const btn = new THREE.Mesh(
      new THREE.BoxGeometry(0.3, 0.3, 0.1),
      new THREE.MeshStandardMaterial({ color: 0x333333 })
    );
    btn.name = 'ColorBtn';
    btn.position.x = 1.5;
    btn.userData.interactivity = {
      onClick: () => {
        colorIdx = (colorIdx + 1) % palette.length;
        lampMat.color.setHex(palette[colorIdx]);
      },
      onHoverIn: () => {
        btn.scale.set(1.2, 1.2, 1.2);
      },
      onHoverOut: () => {
        btn.scale.set(1, 1, 1);
      },
    };
    scene.add(btn);

    const door = new THREE.Mesh(
      new THREE.BoxGeometry(1, 2, 0.1),
      new THREE.MeshStandardMaterial({ color: 0x8b5a2b })
    );
    door.name = 'Door';
    door.position.x = -1.5;
    let open = false;
    door.userData.interactivity = {
      onSelect: () => {
        open = !open;
        door.rotation.y = open ? Math.PI / 2 : 0;
      },
    };
    scene.add(door);

    const visBtn = new THREE.Mesh(
      new THREE.BoxGeometry(0.25, 0.25, 0.1),
      new THREE.MeshStandardMaterial({ color: 0x666666 })
    );
    visBtn.name = 'VisBtn';
    visBtn.position.y = 1.5;
    visBtn.userData.interactivity = {
      toggle: () => {
        lamp.visible = !lamp.visible;
      },
    };
    scene.add(visBtn);

    const leverMat = new THREE.MeshStandardMaterial({ color: 0xff0000 });
    const lever = new THREE.Mesh(new THREE.BoxGeometry(0.2, 1.0, 0.2), leverMat);
    lever.name = 'Lever';
    lever.position.z = -1.5;
    let stage = 0;
    const stageColors = [0xff0000, 0xffff00, 0x00ff00];
    lever.userData.interactivity = {
      onActivate: () => {
        stage = (stage + 1) % 3;
        lever.rotation.z = stage * 0.5;
        leverMat.color.setHex(stageColors[stage]);
      },
    };
    scene.add(lever);
    """

  func testCompileAndReplayTracedCallbacksInSession() async throws {
    let glb = try await ThreeCompiler.compile(Self.c6Script)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))

    let lampIdx = try XCTUnwrap(session.nodeIndex(named: "Lamp"))
    let btnIdx = try XCTUnwrap(session.nodeIndex(named: "ColorBtn"))
    let doorIdx = try XCTUnwrap(session.nodeIndex(named: "Door"))
    let visIdx = try XCTUnwrap(session.nodeIndex(named: "VisBtn"))
    let leverIdx = try XCTUnwrap(session.nodeIndex(named: "Lever"))
    let lampMatIdx = try XCTUnwrap(session.materialIndices(forNode: lampIdx).first)
    let leverMatIdx = try XCTUnwrap(session.materialIndices(forNode: leverIdx).first)

    let advance: (Double) -> Void = { sec in
      var rem = sec
      while rem > 1e-6 {
        let dt = min(0.1, rem)
        session.step(dt: dt)
        rem -= dt
      }
    }

    // 3-color cross-node cycle
    session.dispatchSelect(nodeIndex: btnIdx)
    advance(0.6)
    XCTAssertGreaterThan(session.materialColor(lampMatIdx)?.y ?? 0, 0.9)

    session.dispatchSelect(nodeIndex: btnIdx)
    advance(0.6)
    XCTAssertGreaterThan(session.materialColor(lampMatIdx)?.z ?? 0, 0.9)

    session.dispatchSelect(nodeIndex: btnIdx)
    advance(0.6)
    XCTAssertGreaterThan(session.materialColor(lampMatIdx)?.x ?? 0, 0.9)

    // Door rotation toggle
    session.dispatchSelect(nodeIndex: doorIdx)
    advance(0.6)
    XCTAssertEqual(abs(session.nodeTransform(at: doorIdx)?.rotation.imag.y ?? 0), 0.7071, accuracy: 0.02)

    session.dispatchSelect(nodeIndex: doorIdx)
    advance(0.6)
    XCTAssertEqual(abs(session.nodeTransform(at: doorIdx)?.rotation.imag.y ?? 1), 0.0, accuracy: 0.02)

    // Cross-node visibility toggle
    session.dispatchSelect(nodeIndex: visIdx)
    XCTAssertFalse(session.isNodeVisible(at: lampIdx))
    session.dispatchSelect(nodeIndex: visIdx)
    XCTAssertTrue(session.isNodeVisible(at: lampIdx))

    // Hover highlight pair
    session.dispatchHover(nodeIndex: btnIdx, hovered: true)
    advance(0.4)
    XCTAssertEqual(session.nodeTransform(at: btnIdx)?.scale.x ?? 0, 1.2, accuracy: 0.02)
    session.dispatchHover(nodeIndex: btnIdx, hovered: false)
    advance(0.4)
    XCTAssertEqual(session.nodeTransform(at: btnIdx)?.scale.x ?? 0, 1.0, accuracy: 0.02)

    // 3-state multi-property cycleStates (rotation + material color)
    session.dispatchSelect(nodeIndex: leverIdx)
    advance(0.6)
    XCTAssertGreaterThan(abs(session.nodeTransform(at: leverIdx)?.rotation.imag.z ?? 0), 0.2)
    XCTAssertGreaterThan(session.materialColor(leverMatIdx)?.y ?? 0, 0.9)
  }

  func testRejectsRandomCallbackWithoutPartialGraph() async throws {
    let randomScript = """
      const dice = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshStandardMaterial({ color: 0xffffff })
      );
      dice.name = 'Dice';
      dice.userData.interactivity = {
        onSelect: () => {
          dice.rotation.y = Math.random() * Math.PI;
        },
      };
      scene.add(dice);
      """
    let glb = try await ThreeCompiler.compile(randomScript)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    let diceIdx = try XCTUnwrap(session.nodeIndex(named: "Dice"))
    session.dispatchSelect(nodeIndex: diceIdx)
    session.step(dt: 0.5)
    // Rest pose must remain untouched because non-deterministic callback is rejected cleanly
    XCTAssertEqual(abs(session.nodeTransform(at: diceIdx)?.rotation.imag.y ?? 1), 0.0, accuracy: 1e-4)
  }
}
