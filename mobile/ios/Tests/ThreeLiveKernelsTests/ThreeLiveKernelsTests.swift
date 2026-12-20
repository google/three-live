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
import ThreeLiveKernels
@_spi(Testing) import ThreeLiveRuntime
import XCTest

/// Verifies `ThreeLiveRuntime` + `ThreeLiveKernels` linked *without* `ThreeLiveCompiler` (zero Boa
/// JS engine linked into the test binary).
final class ThreeLiveKernelsTests: XCTestCase {

  private final class HostStubBackend: ThreeCompilerBackend, @unchecked Sendable {
    func compileToGLBSync(_ script: String) throws -> Data {
      Data([0x67, 0x6C, 0x54, 0x46, UInt8(script.utf8.count & 0xFF), 0, 0, 0])
    }

    func compileToUSDZSync(_ script: String) throws -> Data {
      Data([0x50, 0x4B, 0x03, 0x04, UInt8(script.utf8.count & 0xFF), 0, 0, 0])
    }

    func glbToUSDZSync(_ glbData: Data) throws -> Data {
      Data([0x50, 0x4B, 0x03, 0x04, UInt8(glbData.count & 0xFF), 0, 0, 0])
    }

    func aiCall(_ request: String, onCompilerThread: Bool) async throws -> String {
      "{\"ok\":true,\"len\":\(request.utf8.count)}"
    }
  }

  func testRuntimeWithoutNativeCompilerFailsCleanlyUntilBackendRegistered() async throws {
    ThreeCompiler.setBackend(nil)
    defer {
      ThreeCompiler.setDefaultBackendDiscoveryEnabled(true)
      ThreeCompiler.setBackend(nil)
    }

    // In isolated binaries where `ThreeLiveCompilerNative` is not linked, auto-discovery must
    // resolve to `nil` out of the box. Under `swift test` on macOS, SwiftPM links all package
    // `.testTarget`s into a single `.xctest` bundle (loading `ThreeLiveCompilerNative` into the
    // ObjC runtime), so also disable default discovery to deterministically exercise the unlinked
    // `ThreeLiveRuntime` behavior in both test runners.
    if NSClassFromString("ThreeLiveNativeCompilerBackendRegistrar") == nil {
      XCTAssertNil(
        ThreeCompiler.backend,
        "When ThreeLiveCompilerNative is not linked, ThreeCompiler.backend must be nil"
      )
    }
    ThreeCompiler.setDefaultBackendDiscoveryEnabled(false)
    XCTAssertNil(
      ThreeCompiler.backend,
      "When ThreeLiveCompiler is not linked, ThreeCompiler.backend must be nil until setBackend"
    )

    do {
      _ = try await ThreeCompiler.compile("const x = 1;")
      XCTFail("Expected missing backend diagnostic when ThreeLiveCompiler is not linked")
    } catch let error as ThreeCompilerError {
      guard case .compilationFailed(let msg) = error else {
        return XCTFail("Expected .compilationFailed, got \(error)")
      }
      XCTAssertTrue(msg.contains("setBackend"), "Unexpected diagnostic: \(msg)")
    }

    ThreeCompiler.setBackend(HostStubBackend())

    let glb = try await ThreeCompiler.compile("const x = 1;")
    XCTAssertEqual(Array(glb.prefix(4)), [0x67, 0x6C, 0x54, 0x46])
  }

  func testKernelsCAbiTableAndUniformBoxInvocation() throws {
    XCTAssertEqual(ThreeLiveKernels.abiVersion, UInt32(THREE_LIVE_KERNELS_ABI_VERSION))
    XCTAssertEqual(ThreeLiveKernels.kernelCount, 34)

    let boxDesc = try XCTUnwrap(ThreeLiveKernels.descriptor(named: "box"))
    let aoDesc = try XCTUnwrap(ThreeLiveKernels.descriptor(named: "ao_bake"))
    XCTAssertEqual(aoDesc.kernel_id, 25)
    let aoGlobalName = try XCTUnwrap(aoDesc.js_global_name)
    let aoSig = try XCTUnwrap(aoDesc.signature)
    XCTAssertEqual(String(cString: aoGlobalName), "__three_live_native_ao_bake__")
    XCTAssertEqual(String(cString: aoSig), "(b,u32s,b,b,f,f,f)->f32")

    // Verify Tier-1 fast-path kernels #26..#34 are present with matching signatures.
    let tier1Expected: [(UInt32, String, String, String)] = [
      (26, "box_segmented", "__three_live_native_box_segmented__", "(f,f,f,f,f,f)->geom"),
      (27, "sanitize_f32", "__three_live_native_sanitize_f32__", "(b,f,f,f)->f32"),
      (28, "validate_indices", "__three_live_native_validate_indices__", "(i,f,f)->u32"),
      (29, "decompose_mat4_batch", "__three_live_native_decompose_mat4_batch__", "(b,f)->f32"),
      (30, "transform_pos_norm", "__three_live_native_transform_pos_norm__", "(b,b,b)->f32"),
      (31, "max_edge_sq", "__three_live_native_max_edge_sq__", "(b,i,b)->f32"),
      (32, "format_usda_floats", "__three_live_native_format_usda_floats__", "(b)->str"),
      (33, "ao_weld_smooth", "__three_live_native_ao_weld_smooth__", "(b,b,b,u32s,u32s,b)->f32"),
      (
        34,
        "material_preset_ext",
        "__three_live_native_material_preset_ext__",
        "(f,f,f,f,f,f,f,f,f,f,f,f,f,f,f,f,f,f,f,f)->maps3?"
      ),
    ]
    for (expectedId, name, expectedGlobal, expectedSig) in tier1Expected {
      let desc = try XCTUnwrap(ThreeLiveKernels.descriptor(named: name))
      XCTAssertEqual(desc.kernel_id, expectedId)
      XCTAssertEqual(String(cString: try XCTUnwrap(desc.js_global_name)), expectedGlobal)
      XCTAssertEqual(String(cString: try XCTUnwrap(desc.signature)), expectedSig)
    }

    // Smoke-test sanitize_f32 (mode 1: POSITION + bounds, clean path -> 8-float header)
    let sanitizeDesc = try XCTUnwrap(ThreeLiveKernels.descriptor(named: "sanitize_f32"))
    let sanitizeInvoke = try XCTUnwrap(sanitizeDesc.invoke)
    let samplePos: [Float] = [-1.0, 2.0, 0.5, 3.0, -4.0, 1.5]
    let sanOut = samplePos.withUnsafeBytes { rawPos -> ThreeLiveKernelBuffer in
      var slice = ThreeLiveKernelSlice(
        data: rawPos.baseAddress?.assumingMemoryBound(to: UInt8.self),
        len: rawPos.count
      )
      let sScalars: [Double] = [2.0, 3.0, 1.0]
      return sScalars.withUnsafeBufferPointer { sb in
        withUnsafePointer(to: &slice) { sp in
          sanitizeInvoke(sb.baseAddress, sb.count, sp, 1)
        }
      }
    }
    defer { three_live_kernel_free(sanOut.data, sanOut.capacity) }
    XCTAssertEqual(sanOut.status, UInt32(THREE_LIVE_KERNEL_OK))
    XCTAssertEqual(sanOut.len, 8 * MemoryLayout<Float>.size)

    // Smoke-test validate_indices (u16 clean + OOB sentinel)
    let sampleIdx: [UInt16] = [0, 1, 2]
    let maxOk = sampleIdx.withUnsafeBytes { rawIdx -> UInt32 in
      let slice = ThreeLiveKernelSlice(
        data: rawIdx.baseAddress?.assumingMemoryBound(to: UInt8.self),
        len: rawIdx.count
      )
      return three_live_kernel_validate_indices(slice, 1, 3, 3)
    }
    XCTAssertEqual(maxOk, 2)
    let maxOob = sampleIdx.withUnsafeBytes { rawIdx -> UInt32 in
      let slice = ThreeLiveKernelSlice(
        data: rawIdx.baseAddress?.assumingMemoryBound(to: UInt8.self),
        len: rawIdx.count
      )
      return three_live_kernel_validate_indices(slice, 1, 3, 2)
    }
    XCTAssertEqual(maxOob, UInt32.max)

    let invokeFn = try XCTUnwrap(boxDesc.invoke)

    let scalars: [Double] = [2.0, 3.0, 4.0]
    let out = scalars.withUnsafeBufferPointer { scalarBuf -> ThreeLiveKernelBuffer in
      invokeFn(scalarBuf.baseAddress, scalarBuf.count, nil, 0)
    }
    defer {
      three_live_kernel_free(out.data, out.capacity)
    }

    XCTAssertEqual(out.status, UInt32(THREE_LIVE_KERNEL_OK))
    let dataPtr = try XCTUnwrap(out.data)
    XCTAssertGreaterThan(out.len, 16)

    // Header: [pos_f32_len:u32, norm_f32_len:u32, uv_f32_len:u32, idx_u32_len:u32].
    // `out.data` is a 1-byte aligned `uint8_t*`, so use `loadUnaligned` rather than
    // `assumingMemoryBound(to: UInt32.self)`.
    let raw = UnsafeRawPointer(dataPtr)
    XCTAssertEqual(UInt32(littleEndian: raw.loadUnaligned(fromByteOffset: 0, as: UInt32.self)), 72)
    XCTAssertEqual(UInt32(littleEndian: raw.loadUnaligned(fromByteOffset: 4, as: UInt32.self)), 72)
    XCTAssertEqual(UInt32(littleEndian: raw.loadUnaligned(fromByteOffset: 8, as: UInt32.self)), 48)
    XCTAssertEqual(UInt32(littleEndian: raw.loadUnaligned(fromByteOffset: 12, as: UInt32.self)), 36)
  }

  func testDeferredProceduralMaterializationViaNativeKernel() throws {
    let gltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "materials": [
        [
          "name": "asphalt_road",
          "pbrMetallicRoughness": [
            "baseColorFactor": [0.08, 0.08, 0.09, 1.0],
            "roughnessFactor": 0.9,
            "metallicFactor": 0.0,
          ],
          "extras": [
            "xr": [
              "material": [
                "preset": "asphalt",
                "size": 32,
                "scale": 32,
                "seed": 7,
                "aoStrength": 0.8,
                "baseTint": [1.0, 1.0, 1.0],
                "baseRoughness": 1.0,
                "baseMetalness": 0.0,
                "deferred": true,
              ]
            ]
          ],
        ]
      ],
    ]
    let session = XRLiveRuntimeSession(gltf: gltf)
    let count = session.materializeDeferredProceduralTextures { recipe in
      guard let out = ThreeLiveKernels.generateMaterialPreset(
        kind: recipe.kind,
        size: UInt32(recipe.size),
        scale: Int64(recipe.scale),
        seed: recipe.seed,
        color: (recipe.colorRgb.x, recipe.colorRgb.y, recipe.colorRgb.z),
        color2: (recipe.color2Rgb.x, recipe.color2Rgb.y, recipe.color2Rgb.z),
        roughness: recipe.roughness,
        normalStrength: recipe.normalStrength
      ) else { return nil }
      return XRDeferredProceduralMaps(
        size: out.size,
        albedo: out.albedo,
        normal: out.normal,
        orm: out.orm,
        hasAo: recipe.hasAo
      )
    }
    XCTAssertEqual(count, 1)
    let maps = try XCTUnwrap(session.materializedProceduralMaps[0])
    XCTAssertEqual(maps.size, 32)
    XCTAssertEqual(maps.albedo.count, 32 * 32 * 4)
    XCTAssertEqual(maps.normal.count, 32 * 32 * 4)
    XCTAssertEqual(maps.orm.count, 32 * 32 * 4)
    // Verify packed cavity AO in orm.R has relief variation (< 255) for asphalt.
    var minAo: UInt8 = 255
    for i in stride(from: 0, to: maps.orm.count, by: 4) {
      if maps.orm[i] < minAo { minAo = maps.orm[i] }
    }
    XCTAssertLessThan(minAo, 250, "asphalt orm.R must contain packed cavity AO")
    let slots = try XCTUnwrap(session.materialTextureSlots(for: 0))
    XCTAssertEqual(
      slots.texture(for: .metallicRoughness)?.source,
      slots.texture(for: .occlusion)?.source
    )

    // Verify extended C-ABI v1 kernel #34 (material_preset_ext) produces distinct valid maps
    // for wood grain (cathedral vs straight) and fabric weave (plain vs twill).
    let woodCat = try XCTUnwrap(
      ThreeLiveKernels.generateMaterialPresetExt(
        kind: 2,
        size: 16,
        scale: 10,
        seed: 1,
        color: (0.55, 0.35, 0.17),
        color2: (0.55, 0.35, 0.17),
        roughness: 0.6,
        normalStrength: 1.0,
        grain: 0,
        waviness: 0.45
      )
    )
    let woodStr = try XCTUnwrap(
      ThreeLiveKernels.generateMaterialPresetExt(
        kind: 2,
        size: 16,
        scale: 10,
        seed: 1,
        color: (0.55, 0.35, 0.17),
        color2: (0.55, 0.35, 0.17),
        roughness: 0.6,
        normalStrength: 1.0,
        grain: 1,
        waviness: 0.12
      )
    )
    let woodStrDefaultWav = try XCTUnwrap(
      ThreeLiveKernels.generateMaterialPresetExt(
        kind: 2,
        size: 16,
        scale: 10,
        seed: 1,
        color: (0.55, 0.35, 0.17),
        color2: (0.55, 0.35, 0.17),
        roughness: 0.6,
        normalStrength: 1.0,
        grain: 1
      )
    )
    XCTAssertEqual(woodCat.albedo.count, 16 * 16 * 4)
    XCTAssertEqual(woodStr.albedo.count, 16 * 16 * 4)
    XCTAssertNotEqual(woodCat.albedo, woodStr.albedo)
    XCTAssertEqual(woodStrDefaultWav.albedo, woodStr.albedo)

    // Default finished-wood relief must remain calm satin at 256px (no deep gouged blisters under grazing light).
    let woodCalmStr = try XCTUnwrap(
      ThreeLiveKernels.generateMaterialPresetExt(
        kind: 2,
        size: 256,
        scale: 10,
        seed: 59,
        color: (0.85, 0.78, 0.66),
        color2: (0.85, 0.78, 0.66),
        roughness: 0.56,
        normalStrength: 1.0,
        grain: 1,
        waviness: 0.12
      )
    )
    var minWoodNz: UInt8 = 255
    var woodNonFlat = 0
    for idx in stride(from: 0, to: woodCalmStr.normal.count, by: 4) {
      if woodCalmStr.normal[idx + 2] < minWoodNz {
        minWoodNz = woodCalmStr.normal[idx + 2]
      }
      if abs(Int(woodCalmStr.normal[idx]) - 128) > 1 || abs(Int(woodCalmStr.normal[idx + 1]) - 128) > 1 {
        woodNonFlat += 1
      }
    }
    XCTAssertGreaterThanOrEqual(minWoodNz, 244)
    XCTAssertGreaterThan(woodNonFlat, 1000)

    // Calibrated architectural surface presets via ThreeLiveKernels C ABI stay calm & visible
    // at 256px (no excessive normal cliffs on concrete, stucco, marble, fabric, leather, or terrazzo).
    let calmSurfaceSpecs: [(String, UInt32, Int64, Double, UInt8)] = [
      ("marble", 3, 3, 1.0, 238),
      ("concrete", 6, 4, 0.5, 244),
      ("fabric", 8, 32, 1.0, 232),
      ("leather", 9, 12, 1.0, 224),
      ("stucco", 13, 4, 0.45, 244),
      ("terrazzo", 19, 6, 1.0, 232),
    ]
    for (pName, kind, scale, ns, minExpectedNz) in calmSurfaceSpecs {
      let m = try XCTUnwrap(
        ThreeLiveKernels.generateMaterialPreset(
          kind: kind,
          size: 256,
          scale: scale,
          seed: 1,
          color: (0.75, 0.72, 0.68),
          color2: (0.45, 0.42, 0.38),
          roughness: 0.75,
          normalStrength: ns
        )
      )
      var minNz: UInt8 = 255
      var nonFlatCount = 0
      for idx in stride(from: 0, to: m.normal.count, by: 4) {
        let nz = m.normal[idx + 2]
        if nz < minNz { minNz = nz }
        if abs(Int(m.normal[idx]) - 128) > 1 || abs(Int(m.normal[idx + 1]) - 128) > 1 {
          nonFlatCount += 1
        }
      }
      XCTAssertGreaterThanOrEqual(
        minNz,
        minExpectedNz,
        "\(pName) default relief too steep via C ABI: minNz=\(minNz) < \(minExpectedNz)"
      )
      XCTAssertGreaterThan(
        nonFlatCount,
        1000,
        "\(pName) normal map unexpectedly flat via C ABI: nonFlatCount=\(nonFlatCount)"
      )
    }

    let stackedDefGw = try XCTUnwrap(
      ThreeLiveKernels.generateMaterialPresetExt(
        kind: 16,
        size: 64,
        scale: 4,
        seed: 2,
        color: (0.95, 0.94, 0.92),
        color2: (0.78, 0.77, 0.74),
        roughness: 0.35,
        normalStrength: 1.0
      )
    )
    let stackedExplicitGw = try XCTUnwrap(
      ThreeLiveKernels.generateMaterialPresetExt(
        kind: 16,
        size: 64,
        scale: 4,
        seed: 2,
        color: (0.95, 0.94, 0.92),
        color2: (0.78, 0.77, 0.74),
        roughness: 0.35,
        normalStrength: 1.0,
        groutWidth: 0.022
      )
    )
    XCTAssertEqual(stackedDefGw.albedo, stackedExplicitGw.albedo)

    let fabPlain = try XCTUnwrap(
      ThreeLiveKernels.generateMaterialPresetExt(
        kind: 8,
        size: 16,
        scale: 22,
        seed: 3,
        color: (0.25, 0.38, 0.56),
        color2: (0.78, 0.75, 0.68),
        roughness: 0.9,
        normalStrength: 1.0,
        weave: 0
      )
    )
    let fabTwill = try XCTUnwrap(
      ThreeLiveKernels.generateMaterialPresetExt(
        kind: 8,
        size: 16,
        scale: 22,
        seed: 3,
        color: (0.25, 0.38, 0.56),
        color2: (0.78, 0.75, 0.68),
        roughness: 0.9,
        normalStrength: 1.0,
        weave: 1
      )
    )
    XCTAssertNotEqual(fabPlain.albedo, fabTwill.albedo)

    // End-to-end session deferred procedural hydration wired to ThreeLiveKernels.generateMaterialPresetExt
    let m2Gltf: [String: Any] = [
      "asset": ["version": "2.0"],
      "materials": [
        [
          "name": "cabinet_wood_straight",
          "pbrMetallicRoughness": ["baseColorFactor": [1.0, 1.0, 1.0, 1.0]],
          "extras": [
            "xr": [
              "material": [
                "preset": "wood",
                "size": 16,
                "scale": 10,
                "seed": 5,
                "grain": "straight",
                "waviness": 0.1,
                "deferred": true,
              ]
            ]
          ],
        ],
        [
          "name": "bath_tile_custom",
          "pbrMetallicRoughness": ["baseColorFactor": [1.0, 1.0, 1.0, 1.0]],
          "extras": [
            "xr": [
              "material": [
                "preset": "stackedTile",
                "size": 16,
                "scale": 4,
                "seed": 6,
                "groutColor": "#80848a",
                "groutWidth": 0.06,
                "bevel": 0.9,
                "variation": 0.8,
                "deferred": true,
              ]
            ]
          ],
        ],
        [
          "name": "sofa_fabric_twill",
          "pbrMetallicRoughness": ["baseColorFactor": [1.0, 1.0, 1.0, 1.0]],
          "extras": [
            "xr": [
              "material": [
                "preset": "fabric",
                "size": 16,
                "scale": 22,
                "seed": 7,
                "color": "#3b5b8c",
                "color2": "#d8d2c5",
                "weave": "twill",
                "variation": 0.75,
                "deferred": true,
              ]
            ]
          ],
        ],
      ],
    ]
    let m2Session = XRLiveRuntimeSession(gltf: m2Gltf)
    let m2Count = m2Session.materializeDeferredProceduralTextures { recipe in
      let grainCode: UInt32 = recipe.grain == "straight" ? 1 : 0
      let weaveCode: UInt32
      switch recipe.weave {
      case "twill": weaveCode = 1
      case "linen": weaveCode = 2
      default: weaveCode = 0
      }
      guard let out = ThreeLiveKernels.generateMaterialPresetExt(
        kind: recipe.kind,
        size: UInt32(recipe.size),
        scale: Int64(recipe.scale),
        seed: recipe.seed,
        color: (recipe.colorRgb.x, recipe.colorRgb.y, recipe.colorRgb.z),
        color2: (recipe.color2Rgb.x, recipe.color2Rgb.y, recipe.color2Rgb.z),
        roughness: recipe.roughness,
        normalStrength: recipe.normalStrength,
        buttJoints: Int64(recipe.buttJoints),
        boardAspect: recipe.boardAspect,
        grain: grainCode,
        waviness: recipe.waviness,
        groutWidth: recipe.groutWidth,
        bevel: recipe.bevel,
        variation: recipe.variation,
        weave: weaveCode
      ) else { return nil }
      return XRDeferredProceduralMaps(
        size: out.size,
        albedo: out.albedo,
        normal: out.normal,
        orm: out.orm,
        hasAo: recipe.hasAo
      )
    }
    XCTAssertEqual(m2Count, 3)
    for idx in 0..<3 {
      let mMaps = try XCTUnwrap(m2Session.materializedProceduralMaps[idx])
      XCTAssertEqual(mMaps.size, 16)
      XCTAssertTrue(mMaps.isValid)
      let mSlots = try XCTUnwrap(m2Session.materialTextureSlots(for: idx))
      let baseSlot = try XCTUnwrap(mSlots.texture(for: .baseColor))
      XCTAssertEqual(baseSlot.sampler.maxAnisotropy, 8)
      XCTAssertEqual(
        mSlots.texture(for: .metallicRoughness)?.source,
        mSlots.texture(for: .occlusion)?.source
      )
    }

    // Verify tile-stationary bark preset (kind 20) matches JS/Rust parity hashes and calm cavity AO.
    let fnv1a: (Data) -> UInt32 = { data in
      var h: UInt32 = 0x811C_9DC5
      for b in data {
        h ^= UInt32(b)
        h = h &* 0x0100_0193
      }
      return h
    }
    let barkParity = try XCTUnwrap(
      ThreeLiveKernels.generateMaterialPreset(
        kind: 20,
        size: 64,
        scale: 12,
        seed: 7,
        color: (153.0 / 255.0, 102.0 / 255.0, 51.0 / 255.0),
        color2: (217.0 / 255.0, 217.0 / 255.0, 204.0 / 255.0),
        roughness: 0.5,
        normalStrength: 1.25
      )
    )
    XCTAssertEqual(fnv1a(barkParity.albedo), 206_750_410)
    XCTAssertEqual(fnv1a(barkParity.normal), 554_836_477)
    XCTAssertEqual(fnv1a(barkParity.orm), 443_622_050)

    // Verify calibrated wood, concrete, stucco, and leather parity hashes match JS/Rust byte-for-byte.
    let calibratedParityCases: [(String, UInt32, Int64, UInt32, UInt32, UInt32)] = [
      ("wood", 2, 10, 1_926_636_484, 3_511_963_934, 4_071_856_421),
      ("concrete", 6, 4, 1_351_893_253, 923_730_661, 1_881_885_726),
      ("leather", 9, 12, 3_292_632_923, 2_966_911_867, 1_221_237_490),
      ("stucco", 13, 4, 781_742_410, 3_479_514_428, 3_688_046_820),
    ]
    for (label, kind, scale, expAlb, expNrm, expOrm) in calibratedParityCases {
      let out = try XCTUnwrap(
        ThreeLiveKernels.generateMaterialPreset(
          kind: kind,
          size: 64,
          scale: scale,
          seed: 7,
          color: (153.0 / 255.0, 102.0 / 255.0, 51.0 / 255.0),
          color2: (217.0 / 255.0, 217.0 / 255.0, 204.0 / 255.0),
          roughness: 0.5,
          normalStrength: 1.25
        )
      )
      XCTAssertEqual(fnv1a(out.albedo), expAlb, "\(label) albedo parity mismatch")
      XCTAssertEqual(fnv1a(out.normal), expNrm, "\(label) normal parity mismatch")
      XCTAssertEqual(fnv1a(out.orm), expOrm, "\(label) orm parity mismatch")
    }

    let barkDef = try XCTUnwrap(
      ThreeLiveKernels.generateMaterialPreset(
        kind: 20,
        size: 256,
        scale: 12,
        seed: 1,
        color: (115.0 / 255.0, 105.0 / 255.0, 95.0 / 255.0),
        color2: (45.0 / 255.0, 39.0 / 255.0, 34.0 / 255.0),
        roughness: 0.92,
        normalStrength: 1.0
      )
    )
    var barkAoMin: UInt8 = 255
    var barkAoMax: UInt8 = 0
    var barkNzMin: UInt8 = 255
    let n = 256
    var rowM = [Double](repeating: 0.0, count: n)
    var colM = [Double](repeating: 0.0, count: n)
    var qM = [Double](repeating: 0.0, count: 4)
    var lum = [Double](repeating: 0.0, count: n * n)
    var meanLum = 0.0
    for y in 0..<n {
      for x in 0..<n {
        let o = (y * n + x) * 4
        let l = (0.2126 * Double(barkDef.albedo[o])
          + 0.7152 * Double(barkDef.albedo[o + 1])
          + 0.0722 * Double(barkDef.albedo[o + 2])) / 255.0
        lum[y * n + x] = l
        meanLum += l / Double(n * n)
        rowM[y] += l / Double(n)
        colM[x] += l / Double(n)
        let qi = (y >= n / 2 ? 2 : 0) + (x >= n / 2 ? 1 : 0)
        qM[qi] += l / Double(n * n / 4)
        let ao = barkDef.orm[o]
        if ao < barkAoMin { barkAoMin = ao }
        if ao > barkAoMax { barkAoMax = ao }
        let nz = barkDef.normal[o + 2]
        if nz < barkNzMin { barkNzMin = nz }
      }
    }
    var gradX = 0.0
    var gradY = 0.0
    for y in 0..<n {
      let yn = (y + 1) % n
      for x in 0..<n {
        let l0 = lum[y * n + x]
        gradX += abs(lum[y * n + ((x + 1) % n)] - l0)
        gradY += abs(lum[yn * n + x] - l0)
      }
    }
    let vertAniso = gradX / gradY
    let rowStd = (rowM.reduce(0.0) { $0 + ($1 - meanLum) * ($1 - meanLum) } / Double(n)).squareRoot()
    let colStd = (colM.reduce(0.0) { $0 + ($1 - meanLum) * ($1 - meanLum) } / Double(n)).squareRoot()
    let qDev = qM.map { abs($0 - meanLum) }.max() ?? 1.0
    XCTAssertGreaterThanOrEqual(barkAoMin, 115)
    XCTAssertLessThanOrEqual(barkAoMin, 165)
    XCTAssertGreaterThanOrEqual(barkAoMax, 245)
    XCTAssertGreaterThan(barkNzMin, 140)
    XCTAssertLessThan(rowStd, 0.025)
    XCTAssertLessThan(colStd, 0.035)
    XCTAssertLessThan(qDev, 0.025)
    XCTAssertGreaterThanOrEqual(vertAniso, 3.0)
  }
}
