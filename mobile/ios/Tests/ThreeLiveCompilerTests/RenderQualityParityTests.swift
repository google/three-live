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

import XCTest

@testable import ThreeLiveCompiler
@testable import ThreeLiveRuntime

/// Phase P5 cross-platform parity tests for `max-dpr` render scale policy,
/// `ambient-occlusion` (`gtao`/`bake`/`auto`/`off`), and `shadow-maps` (`pcss`/`pcf`/`auto`/`off`)
/// on iOS / visionOS.
final class RenderQualityParityTests: XCTestCase {

  func testRenderScalePolicyMaxDprClampingAndScaleRatio() {
    XCTAssertEqual(RenderScalePolicy.defaultMaxDpr, 2.0, accuracy: 1e-6)
    XCTAssertEqual(RenderScalePolicy.clampMaxDpr(1.5), 1.5, accuracy: 1e-6)
    XCTAssertEqual(RenderScalePolicy.clampMaxDpr(0.1), 0.5, accuracy: 1e-6)
    XCTAssertEqual(RenderScalePolicy.clampMaxDpr(9.0), 4.0, accuracy: 1e-6)
    XCTAssertEqual(RenderScalePolicy.clampMaxDpr(.nan), 2.0, accuracy: 1e-6)

    // 3x Super Retina display capped at max-dpr=2.0 -> effective 2.0, scale 2/3.
    XCTAssertEqual(RenderScalePolicy.effectiveDpr(deviceDpr: 3.0, maxDpr: 2.0), 2.0, accuracy: 1e-6)
    XCTAssertEqual(
      RenderScalePolicy.renderScaleFactor(deviceDpr: 3.0, maxDpr: 2.0), 2.0 / 3.0, accuracy: 1e-6)
    // 2x display with max-dpr=2.0 -> unscaled (1.0).
    XCTAssertEqual(RenderScalePolicy.renderScaleFactor(deviceDpr: 2.0, maxDpr: 2.0), 1.0, accuracy: 1e-6)
  }

  func testAmbientOcclusionAndShadowMapsModes() async throws {
    XCTAssertFalse(XRAmbientOcclusionMode.off.shouldBakeForUSDZ)
    XCTAssertTrue(XRAmbientOcclusionMode.gtao.shouldBakeForUSDZ)
    XCTAssertTrue(XRAmbientOcclusionMode.bake.shouldBakeForUSDZ)
    XCTAssertTrue(XRAmbientOcclusionMode.auto.shouldBakeForUSDZ)

    XCTAssertEqual(XRScreenSpaceContactShadowsMode(parsing: nil), .off)
    XCTAssertEqual(XRScreenSpaceContactShadowsMode(parsing: ""), .on)
    XCTAssertEqual(XRScreenSpaceContactShadowsMode(parsing: " ON "), .on)
    XCTAssertEqual(XRScreenSpaceContactShadowsMode(parsing: "auto"), .auto)
    XCTAssertEqual(XRScreenSpaceContactShadowsMode(parsing: "bogus"), .off)
    XCTAssertFalse(XRScreenSpaceContactShadowsOptions.off.isEnabled)
    let csOpts = XRScreenSpaceContactShadowsOptions(mode: .on, distance: 0.45, intensity: 0.6)
    XCTAssertTrue(csOpts.isEnabled)
    XCTAssertEqual(csOpts.distance, 0.45, accuracy: 1e-6)
    XCTAssertEqual(csOpts.intensity, 0.6, accuracy: 1e-6)
    let csClamped = XRScreenSpaceContactShadowsOptions(mode: .auto, distance: 99, intensity: 0)
    XCTAssertFalse(csClamped.isEnabled)
    XCTAssertEqual(csClamped.distance, 2.0, accuracy: 1e-6)

    XCTAssertEqual(XRShadowMapsMode(rawValue: "pcss"), .pcss)
    XCTAssertEqual(XRShadowMapsMode(rawValue: "pcf"), .pcf)
    XCTAssertEqual(XRShadowMapsMode(rawValue: "auto"), .auto)
    XCTAssertEqual(XRShadowMapsMode(rawValue: "off"), .off)
    XCTAssertFalse(XRShadowMapsMode.pcss.usesVarianceShadowMap)
    XCTAssertFalse(XRShadowMapsMode.auto.usesVarianceShadowMap)
    XCTAssertGreaterThan(XRShadowMapsMode.pcss.pcfRadius, XRShadowMapsMode.pcf.pcfRadius)

    // Large architectural lot (r = 28 m, half = 39.2 m): normalBias stays <= 20 mm (< 44 mm door).
    let bias4k = RenderScalePolicy.computeDirectionalShadowNormalBias(
      frustumHalfExtent: 39.2, mapSize: 4096)
    XCTAssertEqual(bias4k, (2.0 * 39.2 / 4096.0) * 0.85, accuracy: 1e-5)
    XCTAssertLessThanOrEqual(bias4k, 0.02)
    let bias2k = RenderScalePolicy.computeDirectionalShadowNormalBias(
      frustumHalfExtent: 39.2, mapSize: 2048)
    XCTAssertEqual(bias2k, 0.02, accuracy: 1e-6)
    let biasSmall = RenderScalePolicy.computeDirectionalShadowNormalBias(
      frustumHalfExtent: 0.35, mapSize: 2048)
    XCTAssertEqual(biasSmall, 0.001, accuracy: 1e-6)
    XCTAssertEqual(
      RenderScalePolicy.computeDirectionalShadowNormalBias(
        frustumHalfExtent: 39.2, mapSize: 2048, explicitNormalBias: 0.035),
      0.035, accuracy: 1e-6)
    XCTAssertEqual(
      RenderScalePolicy.computeDirectionalShadowNormalBias(
        frustumHalfExtent: 39.2, mapSize: 2048, explicitNormalBias: 0.9),
      0.2, accuracy: 1e-6)
    XCTAssertLessThanOrEqual(
      RenderScalePolicy.computeRealityKitDepthBias(normalBiasMeters: bias2k, isExplicit: false),
      1.5)

    // Tight light-space AABB directional shadow fitting (Web & Android parity) shrinks
    // open-reach.glb's 75.3 m loose sphere frustum and stays finite at zenith [0, 1, 0].
    let winterTight = RenderScalePolicy.computeTightDirectionalShadowBounds(
      boundsMin: SIMD3<Float>(-12.02, -7.01, -18.0),
      boundsMax: SIMD3<Float>(8.68, 16.29, 19.59),
      lightDirection: SIMD3<Float>(-0.925, 0.358, 0.124),
      minHalfExtent: 0.5)
    let oldSpan: Float = 23.52 * 1.6
    XCTAssertLessThan(winterTight.halfExtent, oldSpan * 0.65)
    XCTAssertLessThan(winterTight.depthSpan, oldSpan * 1.2)
    XCTAssertGreaterThan(winterTight.maximumDistance, winterTight.depthSpan)
    let zenithTight = RenderScalePolicy.computeTightDirectionalShadowBounds(
      boundsMin: SIMD3<Float>(-5, 0, -5),
      boundsMax: SIMD3<Float>(5, 8, 5),
      lightDirection: SIMD3<Float>(0, 1, 0))
    XCTAssertTrue(zenithTight.halfExtent.isFinite && zenithTight.halfExtent > 5.0)
    let slope1k = RenderScalePolicy.computeDirectionalShadowSlopeBias(
      filterRadius: 2.0,
      normalBiasMeters: 0.02,
      texelSizeMeters: (2.0 * winterTight.halfExtent) / 1024.0)
    let slope2k = RenderScalePolicy.computeDirectionalShadowSlopeBias(
      filterRadius: 2.0,
      normalBiasMeters: RenderScalePolicy.computeDirectionalShadowNormalBias(
        frustumHalfExtent: winterTight.halfExtent, mapSize: 2048),
      texelSizeMeters: (2.0 * winterTight.halfExtent) / 2048.0)
    XCTAssertGreaterThan(slope1k, slope2k)
    XCTAssertGreaterThanOrEqual(slope1k, 2.0)
    XCTAssertLessThanOrEqual(slope1k, 3.5)

    // Verify native USDZ compilation with GTAO/auto baked AO produces a valid archive.
    let script = """
      const m = new THREE.MeshStandardMaterial({ color: 0xdddddd });
      scene.add(new THREE.Mesh(new THREE.BoxGeometry(2, 0.2, 2), m));
      const box = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.6, 0.6), m);
      box.position.set(0, 0.4, 0);
      scene.add(box);
      """
    let usdz = try await ThreeCompiler.compileUSDZ(
      script,
      ambientOcclusion: XRAmbientOcclusionOptions(mode: .gtao)
    )
    XCTAssertGreaterThan(usdz.count, 500)
  }

  func testTextureAnisotropyPolicyAndSessionSamplers() {
    XCTAssertEqual(RenderScalePolicy.defaultTextureAnisotropy, 8)
    XCTAssertEqual(RenderScalePolicy.clampTextureAnisotropy(8), 8)
    XCTAssertEqual(RenderScalePolicy.clampTextureAnisotropy(1), 1)
    XCTAssertEqual(RenderScalePolicy.clampTextureAnisotropy(64), 16)
    XCTAssertEqual(RenderScalePolicy.clampTextureAnisotropy(0), 8)
    XCTAssertEqual(RenderScalePolicy.clampTextureAnisotropy(-3), 8)
    XCTAssertEqual(RenderScalePolicy.clampTextureAnisotropy(0.2), 1)
    XCTAssertEqual(RenderScalePolicy.clampTextureAnisotropy(1e20), 16)
    XCTAssertEqual(RenderScalePolicy.clampTextureAnisotropy(Double.nan), 8)
    XCTAssertEqual(RenderScalePolicy.clampTextureAnisotropy(Double.infinity), 8)

    XCTAssertEqual(RenderScalePolicy.effectiveTextureAnisotropy(requested: 8, deviceMax: 16), 8)
    XCTAssertEqual(RenderScalePolicy.effectiveTextureAnisotropy(requested: 8, deviceMax: 4), 4)
    XCTAssertEqual(RenderScalePolicy.effectiveTextureAnisotropy(requested: 1, deviceMax: 16), 1)
    XCTAssertEqual(RenderScalePolicy.effectiveTextureAnisotropy(requested: 8, deviceMax: 0), 1)

    XCTAssertTrue(RenderScalePolicy.isAnisotropyEligibleSampler(minFilter: 9987, magFilter: 9729))
    XCTAssertTrue(RenderScalePolicy.isAnisotropyEligibleSampler(minFilter: 9985, magFilter: 9729))
    XCTAssertTrue(RenderScalePolicy.isAnisotropyEligibleSampler(minFilter: 9986, magFilter: 9729))
    XCTAssertFalse(RenderScalePolicy.isAnisotropyEligibleSampler(minFilter: 9728, magFilter: 9729))
    XCTAssertFalse(RenderScalePolicy.isAnisotropyEligibleSampler(minFilter: 9729, magFilter: 9729))
    XCTAssertFalse(RenderScalePolicy.isAnisotropyEligibleSampler(minFilter: 9984, magFilter: 9729))
    XCTAssertFalse(RenderScalePolicy.isAnisotropyEligibleSampler(minFilter: 9987, magFilter: 9728))

    let gltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "images": [["uri": "a.png", "mimeType": "image/png"]],
      "samplers": [
        ["minFilter": 9987, "magFilter": 9729],
        ["minFilter": 9728, "magFilter": 9728],
      ],
      "textures": [
        ["source": 0, "sampler": 0],
        ["source": 0, "sampler": 1],
      ],
      "materials": [
        ["pbrMetallicRoughness": ["baseColorTexture": ["index": 0]]],
        ["pbrMetallicRoughness": ["baseColorTexture": ["index": 1]]],
      ],
    ]
    let session = XRLiveRuntimeSession(gltf: gltf)
    XCTAssertEqual(session.textureAnisotropy, 8)
    XCTAssertEqual(
      session.materialTextureSlots(for: 0)?.texture(for: .baseColor)?.sampler.effectiveMaxAnisotropy(deviceMax: 16),
      8
    )
    XCTAssertEqual(
      session.materialTextureSlots(for: 0)?.texture(for: .baseColor)?.sampler.effectiveMaxAnisotropy(deviceMax: 4),
      4
    )
    XCTAssertEqual(
      session.materialTextureSlots(for: 1)?.texture(for: .baseColor)?.sampler.effectiveMaxAnisotropy(deviceMax: 16),
      1
    )
    session.setTextureAnisotropy(1)
    XCTAssertEqual(session.textureAnisotropy, 1)
    XCTAssertEqual(
      session.materialTextureSlots(for: 0)?.texture(for: .baseColor)?.sampler.effectiveMaxAnisotropy(deviceMax: 16),
      1
    )
    session.setTextureAnisotropy(32)
    XCTAssertEqual(session.textureAnisotropy, 16)
    XCTAssertEqual(
      session.materialTextureSlots(for: 0)?.texture(for: .baseColor)?.sampler.effectiveMaxAnisotropy(deviceMax: 16),
      16
    )
  }
}
