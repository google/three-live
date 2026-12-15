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

final class SkinnedMeshTests: XCTestCase {

  private static let skinnedArmScript = """
    const geo = new THREE.BoxGeometry(0.4, 2.0, 0.4, 1, 6, 1);
    geo.translate(0, 1.0, 0);
    const pos = geo.attributes.position;
    const si = new Uint16Array(pos.count * 4);
    const sw = new Float32Array(pos.count * 4);
    for (let i = 0; i < pos.count; i++) {
      const w1 = Math.max(0, Math.min(1, pos.getY(i) / 2.0));
      si[i * 4] = 0;
      si[i * 4 + 1] = 1;
      sw[i * 4] = 1.0 - w1;
      sw[i * 4 + 1] = w1;
    }
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4));
    geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));

    const rootBone = new THREE.Bone();
    rootBone.name = 'RootBone';
    const upperBone = new THREE.Bone();
    upperBone.name = 'UpperBone';
    upperBone.position.y = 1.0;
    rootBone.add(upperBone);

    const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshStandardMaterial({ color: 0x33aaee }));
    mesh.name = 'ArmMesh';
    mesh.add(rootBone);
    mesh.bind(new THREE.Skeleton([rootBone, upperBone]));
    scene.add(mesh);

    scene.userData.animationDuration = 1.0;
    scene.userData.animationFps = 10;
    function animate(t) {
      upperBone.rotation.z = t * Math.PI * 0.5;
    }
    """

  func testCompileSkinnedMeshProducesGlbSkinsAndUsdzUsdSkel() async throws {
    let glb = try await ThreeCompiler.compile(Self.skinnedArmScript)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))

    XCTAssertEqual(session.skinCount, 1)
    XCTAssertEqual(session.totalJointCount, 2)
    let armIdx = try XCTUnwrap(session.nodeIndex(named: "ArmMesh"))
    XCTAssertEqual(session.skinIndex(forNode: armIdx), 0)
    let rootBoneIdx = try XCTUnwrap(session.nodeIndex(named: "RootBone"))
    XCTAssertNil(session.skinIndex(forNode: rootBoneIdx))
    XCTAssertNil(session.skinIndex(forNode: 999))

    let usdz = try await ThreeCompiler.compileUSDZ(Self.skinnedArmScript)
    let usdzText = String(decoding: usdz, as: UTF8.self)
    XCTAssertTrue(usdzText.contains("def SkelRoot \"Root\""))
    XCTAssertTrue(usdzText.contains("def Skeleton \"ArmMesh_Skin\""))
    XCTAssertTrue(usdzText.contains("def SkelAnimation \"ArmMesh_Skin_Anim\""))
    XCTAssertTrue(usdzText.contains("primvars:skel:jointIndices"))
    XCTAssertTrue(usdzText.contains("primvars:skel:jointWeights"))
  }
}
