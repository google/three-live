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

final class NonPbrRectAreaKtx2Tests: XCTestCase {

  private static let c4Script = """
    const key = new THREE.DirectionalLight(0xffffff, 1.5);
    key.position.set(1, 2, 1);
    scene.add(key);

    const normMesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.5, 8, 8),
      new THREE.MeshNormalMaterial()
    );
    scene.add(normMesh);

    const toonMesh = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshToonMaterial({ color: 0x3399ff })
    );
    scene.add(toonMesh);

    const rect = new THREE.RectAreaLight(0xffddaa, 2.0, 4.0, 2.0);
    rect.name = 'StudioSoftbox';
    rect.position.set(0, 3, 2);
    rect.lookAt(0, 0, 0);
    scene.add(rect);

    // Minimal valid KHR_texture_basisu container (ETC1S / BasisLZ, 1 level, 2D).
    const ktx = new Uint8Array(164);
    const magic = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];
    for (let i = 0; i < 12; i++) ktx[i] = magic[i];
    const dv = new DataView(ktx.buffer);
    dv.setUint32(20, 64, true);
    dv.setUint32(24, 64, true);
    dv.setUint32(36, 1, true);
    dv.setUint32(40, 1, true);
    dv.setUint32(44, 1, true);
    dv.setUint32(48, 104, true);
    dv.setUint32(52, 44, true);
    dv.setUint32(80, 148, true);
    dv.setUint32(88, 16, true);
    dv.setUint32(104, 44, true);
    ktx[116] = 163;
    const ctex = new THREE.CompressedTexture([], 64, 64);
    ctex.userData = {
      ktx2Bytes: ktx,
      fallbackRgba: {
        width: 2,
        height: 2,
        data: new Uint8Array([255,0,0,255, 0,255,0,255, 0,0,255,255, 255,255,255,255]),
      },
    };
    scene.add(new THREE.Mesh(
      new THREE.BoxGeometry(0.5, 0.5, 0.5),
      new THREE.MeshStandardMaterial({ map: ctex })
    ));
    """

  func testCompileNonPbrRectAreaAndKtx2() async throws {
    let glb = try await ThreeCompiler.compile(Self.c4Script)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))

    XCTAssertNotNil(session.tslMaterialGraph(at: 0))
    XCTAssertNotNil(session.tslMaterialGraph(at: 1))
    XCTAssertEqual(session.ktx2TextureCount, 1)
    XCTAssertEqual(session.webpTextureCount, 0)

    // P1b-ii: verify EXT_texture_webp detection and scene-graph image resolution parity
    let webpRoot: [String: Any] = [
      "asset": ["version": "2.0"],
      "images": [["mimeType": "image/webp", "uri": "data:image/webp;base64,UklGRg=="]],
      "textures": [["extensions": ["EXT_texture_webp": ["source": 0]]]],
      "materials": [["pbrMetallicRoughness": ["baseColorTexture": ["index": 0]]]],
      "extensionsUsed": ["EXT_texture_webp"],
      "extensionsRequired": ["EXT_texture_webp"],
    ]
    let webpSession = XRLiveRuntimeSession(gltf: webpRoot)
    XCTAssertEqual(webpSession.webpTextureCount, 1)
    XCTAssertEqual(webpSession.ktx2TextureCount, 0)
    let webpSlots = XRMaterialTextureSlots.parseFromGLTF(webpRoot)
    XCTAssertEqual(webpSlots.first?.texture(for: .baseColor)?.source.mimeType, "image/webp")

    let rectLight = try XCTUnwrap(
      session.punctualLights.first(where: { $0.type == "spot" && $0.rectWidth != nil }))
    XCTAssertEqual(rectLight.rectWidth ?? 0, 4.0, accuracy: 0.001)
    XCTAssertEqual(rectLight.rectHeight ?? 0, 2.0, accuracy: 0.001)
    // Flux-matched spot intensity I = L * w * h (Three.js power parity).
    XCTAssertEqual(rectLight.intensity, 2.0 * 4.0 * 2.0, accuracy: 0.001)

    let usdz = try await ThreeCompiler.compileUSDZ(Self.c4Script)
    let usdzText = String(decoding: usdz, as: UTF8.self)
    XCTAssertTrue(usdzText.contains("def RectLight \"StudioSoftbox\""))
    XCTAssertTrue(usdzText.contains("float inputs:intensity = 2.0"))
    XCTAssertTrue(usdzText.contains("float inputs:width = 4.0"))
    XCTAssertTrue(usdzText.contains("float inputs:height = 2.0"))
  }
}
