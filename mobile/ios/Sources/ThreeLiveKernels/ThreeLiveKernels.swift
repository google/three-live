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
@_exported import ThreeLiveKernelsC

/// Boa-free native geometry, CSG, procedural texture, PNG/DEFLATE, UTF-8, and USDZ kernels
/// (`THREE_LIVE_KERNELS_ABI_VERSION == 1`) for host apps that run `three-live-compiler-bundle.min.js`
/// inside their own JavaScript engine.
public enum ThreeLiveKernels {
  /// Returns the ABI version implemented by the linked `ThreeLiveKernels` library (`1`).
  public static var abiVersion: UInt32 {
    three_live_kernels_abi_version()
  }

  /// Returns the static kernel descriptor table for generic host JS registration loops.
  public static func descriptors() -> UnsafeBufferPointer<ThreeLiveKernelDescriptor> {
    var count: Int = 0
    guard let base = three_live_kernels_table(&count), count > 0 else {
      return UnsafeBufferPointer(start: nil, count: 0)
    }
    return UnsafeBufferPointer(start: base, count: count)
  }

  /// Number of native kernels registered in `three_live_kernels_table`.
  public static var kernelCount: Int {
    descriptors().count
  }

  /// Synthesized RGBA8 maps returned by `three_live_kernel_material_preset` (C-ABI v1).
  public struct MaterialPresetOutput: Sendable, Equatable {
    public let size: Int
    public let albedo: Data
    public let normal: Data
    public let orm: Data

    public init(size: Int, albedo: Data, normal: Data, orm: Data) {
      self.size = size
      self.albedo = albedo
      self.normal = normal
      self.orm = orm
    }
  }

  /// Synthesizes canonical `[albedo, normal, orm]` RGBA8 textures via the C-ABI v1
  /// `three_live_kernel_material_preset` kernel (freeing the Rust buffer before returning).
  /// `orm.R` carries cavity AO for all AO-bearing presets (`0x00F7_FDC4`).
  public static func generateMaterialPreset(
    kind: UInt32,
    size: UInt32,
    scale: Int64,
    seed: UInt32,
    color: (Double, Double, Double),
    color2: (Double, Double, Double),
    roughness: Double,
    normalStrength: Double
  ) -> MaterialPresetOutput? {
    guard kind < 24, size >= 4, size <= 512, scale >= 1, scale <= 256,
      color.0.isFinite, color.1.isFinite, color.2.isFinite,
      color2.0.isFinite, color2.1.isFinite, color2.2.isFinite,
      roughness.isFinite, normalStrength.isFinite
    else { return nil }
    let buf = three_live_kernel_material_preset(
      kind,
      size,
      scale,
      seed,
      color.0,
      color.1,
      color.2,
      color2.0,
      color2.1,
      color2.2,
      roughness,
      normalStrength
    )
    defer {
      if buf.data != nil {
        three_live_kernel_free(buf.data, buf.capacity)
      }
    }
    guard buf.status == UInt32(THREE_LIVE_KERNEL_OK),
      let dataPtr = buf.data,
      buf.len >= 4
    else { return nil }
    let mapLen = Int(UnsafeRawPointer(dataPtr).loadUnaligned(fromByteOffset: 0, as: UInt32.self))
    let dim = Int(size)
    let expected = dim * dim * 4
    guard mapLen == expected, buf.len == 4 + mapLen * 3 else { return nil }
    let albedo = Data(bytes: dataPtr.advanced(by: 4), count: mapLen)
    let normal = Data(bytes: dataPtr.advanced(by: 4 + mapLen), count: mapLen)
    let orm = Data(bytes: dataPtr.advanced(by: 4 + mapLen * 2), count: mapLen)
    return MaterialPresetOutput(size: dim, albedo: albedo, normal: normal, orm: orm)
  }

  /// Synthesizes canonical `[albedo, normal, orm]` RGBA8 textures via the extended C-ABI v1
  /// `three_live_kernel_material_preset_ext` kernel (kernel #34), supporting `shiplap`, `wood`,
  /// `subwayTile`, `stackedTile`, `fabric`, and `asphalt` optional knobs.
  public static func generateMaterialPresetExt(
    kind: UInt32,
    size: UInt32,
    scale: Int64,
    seed: UInt32,
    color: (Double, Double, Double),
    color2: (Double, Double, Double),
    roughness: Double,
    normalStrength: Double,
    buttJoints: Int64 = 2,
    boardAspect: Double = 1.0,
    grain: UInt32 = 0,
    waviness: Double? = nil,
    groutWidth: Double? = nil,
    bevel: Double = 0.5,
    variation: Double = 0.5,
    weave: UInt32 = 0
  ) -> MaterialPresetOutput? {
    let resolvedWav = waviness ?? (grain == 1 ? 0.12 : 0.45)
    let resolvedGw = groutWidth ?? (kind == 16 ? 0.022 : 0.024)
    guard kind < 24, size >= 4, size <= 512, scale >= 1, scale <= 256,
      buttJoints >= 0, buttJoints <= 16, grain <= 1, weave <= 2,
      color.0.isFinite, color.1.isFinite, color.2.isFinite,
      color2.0.isFinite, color2.1.isFinite, color2.2.isFinite,
      roughness.isFinite, normalStrength.isFinite,
      boardAspect.isFinite, boardAspect >= 0.125, boardAspect <= 16.0,
      resolvedWav.isFinite, resolvedWav >= 0.0, resolvedWav <= 1.0,
      resolvedGw.isFinite, resolvedGw >= 0.005, resolvedGw <= 0.25,
      bevel.isFinite, bevel >= 0.0, bevel <= 1.0,
      variation.isFinite, variation >= 0.0, variation <= 1.0
    else { return nil }
    let buf = three_live_kernel_material_preset_ext(
      kind,
      size,
      scale,
      seed,
      color.0,
      color.1,
      color.2,
      color2.0,
      color2.1,
      color2.2,
      roughness,
      normalStrength,
      buttJoints,
      boardAspect,
      grain,
      resolvedWav,
      resolvedGw,
      bevel,
      variation,
      weave
    )
    defer {
      if buf.data != nil {
        three_live_kernel_free(buf.data, buf.capacity)
      }
    }
    guard buf.status == UInt32(THREE_LIVE_KERNEL_OK),
      let dataPtr = buf.data,
      buf.len >= 4
    else { return nil }
    let mapLen = Int(UnsafeRawPointer(dataPtr).loadUnaligned(fromByteOffset: 0, as: UInt32.self))
    let dim = Int(size)
    let expected = dim * dim * 4
    guard mapLen == expected, buf.len == 4 + mapLen * 3 else { return nil }
    let albedo = Data(bytes: dataPtr.advanced(by: 4), count: mapLen)
    let normal = Data(bytes: dataPtr.advanced(by: 4 + mapLen), count: mapLen)
    let orm = Data(bytes: dataPtr.advanced(by: 4 + mapLen * 2), count: mapLen)
    return MaterialPresetOutput(size: dim, albedo: albedo, normal: normal, orm: orm)
  }

  /// Looks up a kernel descriptor by its `__three_live_host__` method name (e.g. `"box"`).
  public static func descriptor(named name: String) -> ThreeLiveKernelDescriptor? {
    for desc in descriptors() {
      guard let cName = desc.name else { continue }
      if String(cString: cName) == name {
        return desc
      }
    }
    return nil
  }
}
