// Copyright 2026 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

// Frame capture for streaming what the user sees to Gemini Live (`XRGeminiLiveController`'s
// frame provider), keeping each sent frame's camera matrices so detections the model reports can be
// unprojected against the image it actually saw.

import Foundation
import simd

/// A captured frame: JPEG bytes plus the camera it was rendered with.
public struct XRCapturedFrame: Sendable {
  public var jpeg: Data
  public var width: Int
  public var height: Int
  /// Column-major camera world matrix.
  public var cameraWorld: simd_float4x4
  /// Column-major projection matrix.
  public var projection: simd_float4x4
  public var timestamp: TimeInterval

  public init(
    jpeg: Data, width: Int, height: Int, cameraWorld: simd_float4x4, projection: simd_float4x4,
    timestamp: TimeInterval
  ) {
    self.jpeg = jpeg
    self.width = width
    self.height = height
    self.cameraWorld = cameraWorld
    self.projection = projection
    self.timestamp = timestamp
  }
}

/// Image encoding format for supersampled photo capture (`capturePhoto` / Web `toBlob`/`toDataURL`).
public enum XRCapturePhotoFormat: String, Sendable, CaseIterable {
  case png
  case jpeg
  case webp

  public var mimeType: String {
    switch self {
    case .png: return "image/png"
    case .jpeg: return "image/jpeg"
    case .webp: return "image/webp"
    }
  }
}

/// Options matching Web `CaptureOptions` (`toBlob` / `toDataURL`) and Android `CapturePhotoOptions`.
public struct XRCapturePhotoOptions: Sendable {
  public var scale: Double?
  public var width: Int?
  public var height: Int?
  public var maxDimension: Int
  public var format: XRCapturePhotoFormat
  public var quality: Double

  public init(
    scale: Double? = nil,
    width: Int? = nil,
    height: Int? = nil,
    maxDimension: Int = XRFrameCapture.maxPhotoDimension,
    format: XRCapturePhotoFormat = .png,
    quality: Double = 0.92
  ) {
    self.scale = scale
    self.width = width
    self.height = height
    self.maxDimension = maxDimension
    self.format = format
    self.quality = quality
  }
}

/// Encoded photo returned by `ARViewFrameSource.capturePhoto(...)`.
public struct XRCapturedPhoto: Sendable {
  public var data: Data
  public var mimeType: String
  public var width: Int
  public var height: Int

  public init(data: Data, mimeType: String, width: Int, height: Int) {
    self.data = data
    self.mimeType = mimeType
    self.width = width
    self.height = height
  }

  /// RFC 2397 data URL (`data:<mimeType>;base64,...`), matching Web `toDataURL()`.
  public var dataURL: String {
    XRFrameCapture.encodeDataURL(data: data, mimeType: mimeType)
  }
}

/// Platform-neutral helpers for frame capture.
public enum XRFrameCapture {
  /// Default longest edge of streamed frames, in pixels.
  public static let defaultMaxEdge = 768
  /// Hard upper bound (in pixels) for supersampled photo capture (`toBlob` / `toDataURL` parity).
  public static let maxPhotoDimension = 4096
  /// Number of sent frames whose matrices are kept.
  public static let history = 4

  /// Resolves even, aspect-preserving photo dimensions clamped proportionally to
  /// `min(maxDimension, deviceMax, maxPhotoDimension)` (≥ 2 px). Explicit `width`/`height`
  /// override `scale`; non-finite or `<= 0` scale values fall back safely to `1.0`.
  public static func resolvePhotoDimensions(
    baseWidth: Int,
    baseHeight: Int,
    scale: Double? = nil,
    width: Int? = nil,
    height: Int? = nil,
    maxDimension: Int? = nil,
    deviceMax: Int? = nil
  ) -> (width: Int, height: Int) {
    let reqMax = (maxDimension ?? maxPhotoDimension) > 0 ? (maxDimension ?? maxPhotoDimension) : maxPhotoDimension
    let devMax = (deviceMax ?? maxPhotoDimension) > 0 ? (deviceMax ?? maxPhotoDimension) : maxPhotoDimension
    let cap = max(2, (min(reqMax, min(devMax, maxPhotoDimension)) / 2) * 2)
    let bw = Double(baseWidth > 0 ? baseWidth : 300)
    let bh = Double(baseHeight > 0 ? baseHeight : 150)
    let baseMax = max(bw, bh)
    let rw = bw / baseMax
    let rh = bh / baseMax
    let capD = Double(cap)
    let ow = width.flatMap { $0 > 0 ? Double($0) : nil }
    let oh = height.flatMap { $0 > 0 ? Double($0) : nil }
    var w: Double
    var h: Double
    if let ow = ow, let oh = oh {
      w = ow
      h = oh
    } else if let ow = ow {
      w = ow
      h = rw > 0 ? (ow / rw) * rh : capD
      if !h.isFinite {
        w = rw * capD
        h = rh * capD
      }
    } else if let oh = oh {
      h = oh
      w = rh > 0 ? (oh / rh) * rw : capD
      if !w.isFinite {
        w = rw * capD
        h = rh * capD
      }
    } else {
      let rawS = scale.flatMap { $0.isFinite && $0 > 0 ? $0 : nil } ?? 1.0
      let s = min(rawS, capD / baseMax)
      w = bw * s
      h = bh * s
    }
    let longest = max(w, h)
    if !longest.isFinite {
      w = rw * capD
      h = rh * capD
    } else if longest > capD {
      let k = capD / longest
      w *= k
      h *= k
    }
    func toEven(_ v: Double) -> Int {
      let clamped = max(2.0, min(capD, v))
      return max(2, min(cap, Int((clamped / 2.0).rounded()) * 2))
    }
    return (toEven(w), toEven(h))
  }

  /// Clamps a lossy compression quality to `[0, 1]` (default `0.92` for non-finite inputs).
  public static func clampQuality(_ quality: Double) -> Double {
    quality.isFinite ? max(0.0, min(1.0, quality)) : 0.92
  }

  /// Formats raw image bytes as a base64 `data:` URL.
  public static func encodeDataURL(data: Data, mimeType: String) -> String {
    "data:\(mimeType);base64,\(data.base64EncodedString())"
  }

  /// Scales `(width, height)` so the longest edge is at most `maxEdge`, keeping aspect (≥ 1 px).
  public static func fit(width: Int, height: Int, maxEdge: Int) -> (width: Int, height: Int) {
    guard width > 0, height > 0 else { return (0, 0) }
    let longest = max(width, height)
    guard longest > maxEdge else { return (width, height) }
    let k = Double(maxEdge) / Double(longest)
    return (max(1, Int((Double(width) * k).rounded())), max(1, Int((Double(height) * k).rounded())))
  }

  /// OpenGL-style perspective projection (column-major), as used by `WorldUnderstanding`.
  public static func perspective(fovYDegrees: Double, aspect: Double, near: Float = 0.05, far: Float = 100)
    -> simd_float4x4
  {
    let f = Float(1 / tan(max(1, min(179, fovYDegrees)) * .pi / 360))
    let a = Float(aspect.isFinite && aspect > 0 ? aspect : 1)
    return simd_float4x4(columns: (
      SIMD4<Float>(f / a, 0, 0, 0),
      SIMD4<Float>(0, f, 0, 0),
      SIMD4<Float>(0, 0, (far + near) / (near - far), -1),
      SIMD4<Float>(0, 0, 2 * far * near / (near - far), 0)
    ))
  }
}

/// Thread-safe ring of recently sent frames.
public final class XRFrameHistory: @unchecked Sendable {
  private let lock = NSLock()
  private var frames: [XRCapturedFrame] = []

  public init() {}

  public func remember(_ frame: XRCapturedFrame) {
    lock.lock()
    frames.append(frame)
    if frames.count > XRFrameCapture.history { frames.removeFirst(frames.count - XRFrameCapture.history) }
    lock.unlock()
  }

  /// The most recently sent frame (what the model last saw).
  public var latest: XRCapturedFrame? {
    lock.lock()
    defer { lock.unlock() }
    return frames.last
  }
}

#if canImport(RealityKit) && canImport(UIKit) && canImport(ARKit) && os(iOS)
  import ARKit
  import RealityKit
  import UIKit

  /// Captures `ARView` snapshots (rendered scene, plus the camera feed in AR mode) as JPEG frames.
  ///
  /// ```swift
  /// let frames = ARViewFrameSource(arView: arView) { 45 }
  /// let gemini = XRGeminiLiveController(frameProvider: frames.makeProvider(), audioSink: AVAudioPcmSink())
  /// ```
  @MainActor
  public final class ARViewFrameSource {
    /// When `true`, no frames are captured (e.g. the app is in the background).
    public var paused = false
    /// Optional capability policy override (`nil` falls back to `ThreeLiveCapabilities.defaultPolicy`).
    public var capabilities: ThreeLiveCapabilities? {
      didSet { capabilityGuard.reset() }
    }
    /// Optional callback notified whenever frame capture is refused by capability policy.
    public var onCapabilityDenied: ((CapabilityDeniedEvent) -> Void)?
    /// Recently sent frames and their camera matrices.
    public let history = XRFrameHistory()

    private let capabilityGuard = CapabilityGuard()
    private weak var arView: ARView?
    private let maxEdge: Int
    private let fieldOfViewDegrees: () -> Double
    private var photoInFlight = false

    /// - Parameters:
    ///   - fieldOfViewDegrees: the vertical field of view of the non-AR camera (AR mode uses
    ///     ARKit's projection instead).
    public init(arView: ARView, maxEdge: Int = XRFrameCapture.defaultMaxEdge, fieldOfViewDegrees: @escaping () -> Double) {
      self.arView = arView
      self.maxEdge = maxEdge
      self.fieldOfViewDegrees = fieldOfViewDegrees
    }

    /// A frame provider for `XRGeminiLiveController` (may be called from any thread).
    public nonisolated func makeProvider() -> XRGeminiLiveController.FrameProvider {
      return { [weak self] done in
        Task { @MainActor in
          guard let self = self else {
            done(nil)
            return
          }
          self.capture { done($0?.jpeg) }
        }
      }
    }

    /// Captures one `XRCapturedFrame` (JPEG plus camera matrices) for on-device detectors such as
    /// `XRObjectDetectionLoop` (may be called from any thread).
    public nonisolated func makeFrameCapture() -> (@escaping @Sendable (XRCapturedFrame?) -> Void) -> Void {
      return { [weak self] done in
        Task { @MainActor in
          guard let self = self else {
            done(nil)
            return
          }
          self.capture(done)
        }
      }
    }

    /// The camera's world matrix and projection for `arView` right now (ARKit's projection in AR
    /// mode, otherwise a perspective with `fieldOfViewDegrees`), or `nil` before layout. Used to
    /// unproject 2D detections with `XRDetections.detect`.
    public static func cameraMatrices(of arView: ARView, fieldOfViewDegrees: Double)
      -> (world: simd_float4x4, projection: simd_float4x4)?
    {
      let size = arView.bounds.size
      guard size.width > 0, size.height > 0 else { return nil }
      let projection: simd_float4x4
      if let camera = arView.session.currentFrame?.camera, arView.cameraMode == .ar {
        projection = camera.projectionMatrix(
          for: arView.window?.windowScene?.interfaceOrientation ?? .portrait, viewportSize: size,
          zNear: 0.05, zFar: 100)
      } else {
        projection = XRFrameCapture.perspective(
          fovYDegrees: fieldOfViewDegrees, aspect: Double(size.width / size.height))
      }
      return (world: arView.cameraTransform.matrix, projection: projection)
    }

    private func capture(_ done: @escaping (XRCapturedFrame?) -> Void) {
      guard !paused else {
        done(nil)
        return
      }
      let policy = capabilities ?? ThreeLiveCapabilities.defaultPolicy
      guard
        capabilityGuard.check(
          policy: policy,
          capability: .camera,
          feature: "arViewFrameSource",
          dedup: true,
          onDenied: onCapabilityDenied
        ),
        let arView = arView,
        let matrices = ARViewFrameSource.cameraMatrices(of: arView, fieldOfViewDegrees: fieldOfViewDegrees())
      else {
        done(nil)
        return
      }
      let world = matrices.world
      let projection = matrices.projection
      let maxEdge = self.maxEdge
      let history = self.history
      arView.snapshot(saveToHDR: false) { image in
        guard let image = image, let cg = image.cgImage else {
          done(nil)
          return
        }
        let fitted = XRFrameCapture.fit(width: cg.width, height: cg.height, maxEdge: maxEdge)
        let format = UIGraphicsImageRendererFormat.default()
        format.scale = 1
        let renderer = UIGraphicsImageRenderer(
          size: CGSize(width: fitted.width, height: fitted.height), format: format)
        let data = renderer.jpegData(withCompressionQuality: 0.6) { _ in
          image.draw(in: CGRect(x: 0, y: 0, width: fitted.width, height: fitted.height))
        }
        let frame = XRCapturedFrame(
          jpeg: data, width: fitted.width, height: fitted.height, cameraWorld: world, projection: projection,
          timestamp: Date().timeIntervalSince1970)
        history.remember(frame)
        done(frame)
      }
    }

    /// Captures a clean, optionally supersampled photo snapshot without HUD overlays (parity with
    /// Web `toBlob`/`toDataURL`). Guards against re-entrant captures and clamps output to even
    /// dimensions `<= min(maxDimension, 4096)`. On non-AR views, temporarily elevates
    /// `contentScaleFactor` up to the requested multiplier and restores it upon completion.
    /// Note: UIKit has no built-in WebP encoder, so `.webp` falls back to PNG (`image/png`).
    public func capturePhoto(
      scale: Double? = nil,
      maxDimension: Int = XRFrameCapture.maxPhotoDimension,
      format: XRCapturePhotoFormat = .png,
      quality: Double = 0.92,
      completion: @escaping (XRCapturedPhoto?) -> Void
    ) {
      capturePhoto(
        options: XRCapturePhotoOptions(
          scale: scale, maxDimension: maxDimension, format: format, quality: quality),
        completion: completion)
    }

    /// Captures a photo snapshot with full `XRCapturePhotoOptions`.
    public func capturePhoto(
      options: XRCapturePhotoOptions,
      completion: @escaping (XRCapturedPhoto?) -> Void
    ) {
      guard !paused, !photoInFlight, let arView = arView else {
        completion(nil)
        return
      }
      let policy = capabilities ?? ThreeLiveCapabilities.defaultPolicy
      guard
        capabilityGuard.check(
          policy: policy,
          capability: .camera,
          feature: "arViewFrameSource",
          dedup: true,
          onDenied: onCapabilityDenied
        )
      else {
        completion(nil)
        return
      }
      let bounds = arView.bounds.size
      guard bounds.width.isFinite, bounds.height.isFinite, bounds.width > 0, bounds.height > 0 else {
        completion(nil)
        return
      }
      let limit = Double(XRFrameCapture.maxPhotoDimension)
      let rawMax = max(Double(bounds.width), Double(bounds.height))
      let baseScale = rawMax > limit ? limit / rawMax : 1.0
      let baseW = max(1, Int((Double(bounds.width) * baseScale).rounded()))
      let baseH = max(1, Int((Double(bounds.height) * baseScale).rounded()))
      let target = XRFrameCapture.resolvePhotoDimensions(
        baseWidth: baseW,
        baseHeight: baseH,
        scale: options.scale,
        width: options.width,
        height: options.height,
        maxDimension: options.maxDimension,
        deviceMax: XRFrameCapture.maxPhotoDimension
      )
      photoInFlight = true
      let prevScale = arView.contentScaleFactor
      let wantScale = max(Double(target.width) / Double(baseW), Double(target.height) / Double(baseH))
      let maxSafeScale = limit / Double(max(baseW, baseH))
      let appliedScale = min(4.0, min(wantScale, maxSafeScale))
      let changedScale = arView.cameraMode != .ar && appliedScale > Double(prevScale)
      if changedScale {
        arView.contentScaleFactor = CGFloat(appliedScale)
      }
      let q = CGFloat(XRFrameCapture.clampQuality(options.quality))
      let fmt = options.format
      arView.snapshot(saveToHDR: false) { [weak self, weak arView] image in
        Task { @MainActor in
          if changedScale, let arView = arView {
            arView.contentScaleFactor = prevScale
          }
          self?.photoInFlight = false
          guard self?.paused != true, let image = image else {
            completion(nil)
            return
          }
          let renderFmt = UIGraphicsImageRendererFormat.default()
          renderFmt.scale = 1
          let renderer = UIGraphicsImageRenderer(
            size: CGSize(width: target.width, height: target.height), format: renderFmt)
          let rect = CGRect(x: 0, y: 0, width: target.width, height: target.height)
          let data: Data
          let mime: String
          switch fmt {
          case .jpeg:
            data = renderer.jpegData(withCompressionQuality: q) { _ in image.draw(in: rect) }
            mime = fmt.mimeType
          case .png, .webp:
            data = renderer.pngData { _ in image.draw(in: rect) }
            mime = XRCapturePhotoFormat.png.mimeType
          }
          completion(XRCapturedPhoto(data: data, mimeType: mime, width: target.width, height: target.height))
        }
      }
    }
  }
#endif
