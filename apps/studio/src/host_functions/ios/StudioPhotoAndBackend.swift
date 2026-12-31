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

import AetherUXSdk
import Foundation
import Security
import aether_client_core_shared

#if canImport(Compression)
  import Compression
#endif

#if canImport(UIKit)
  import UIKit
#elseif canImport(AppKit)
  import AppKit
#endif

#if canImport(Photos)
  import Photos
#endif

#if canImport(CoreGraphics)
  import CoreGraphics
#endif

#if canImport(PDFKit)
  import PDFKit
#endif

extension StudioHostRuntime {
  func normalizePhotoProvider(_ raw: String) -> String {
    let s = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if s == "gemini" || s == "openai" { return s }
    return ""
  }

  func currentViewportPointsOnMain() -> (width: Double, height: Double) {
    #if canImport(UIKit)
      return MainActor.assumeIsolated {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let bounds =
          scenes.flatMap(\.windows).first(where: \.isKeyWindow)?.bounds
          ?? scenes.flatMap(\.windows).first?.bounds
          ?? UIScreen.main.bounds
        return (Double(bounds.width), Double(bounds.height))
      }
    #elseif canImport(AppKit)
      return MainActor.assumeIsolated {
        let size = NSScreen.main?.visibleFrame.size ?? CGSize(width: 1280, height: 800)
        return (Double(size.width), Double(size.height))
      }
    #else
      return (390.0, 844.0)
    #endif
  }

  func syncPhotoStageLayoutOnMain(_ store: StateStore, photoWidth: Int, photoHeight: Int) {
    let vp = currentViewportPointsOnMain()
    let vw = vp.width > 0 ? vp.width : 390.0
    let vh = vp.height > 0 ? vp.height : 844.0
    let compact = vw < 640.0 || vh < 560.0
    let pw = photoWidth > 0 ? Double(photoWidth) : vw
    let ph = photoHeight > 0 ? Double(photoHeight) : vh
    let aspect = max(0.25, min(4.0, pw / ph))
    let hasExtraRow =
      (!readStr(store, "photoRealDataUrl", "").isEmpty && readStr(store, "photoRenderSource", "") != "cycles") ||
      !readStr(store, "photoError", "").isEmpty ||
      !readStr(store, "frameAutoError", "").isEmpty
    let chromeH = compact ? (hasExtraRow ? 184.0 : 124.0) : (hasExtraRow ? 188.0 : 128.0)
    let availW = compact ? max(120.0, floor(vw - 24.0)) : max(360.0, floor(min(vw * 0.92, 1280.0) - 44.0))
    let availH = compact ? max(80.0, floor(vh - chromeH)) : max(240.0, floor(vh * 0.92 - chromeH))
    var stageW = availW
    var stageH = stageW / aspect
    if stageH > availH {
      stageH = availH
      stageW = stageH * aspect
    }
    let minStage = compact ? 80 : 160
    let finalW = max(minStage, min(Int(availW), Int(stageW.rounded())))
    let finalH = max(minStage, min(Int(availH), Int(stageH.rounded())))
    store.setState(key: "photoStageW", value: "\(finalW)px")
    store.setState(key: "photoStageH", value: "\(finalH)px")
    let orient = normalizePhotoOrientation(
      readStr(store, "photoOrientation", ""),
      viewportWidth: vw,
      viewportHeight: vh
    )
    let vfAspect = orient == "portrait" ? (3.0 / 4.0) : (4.0 / 3.0)
    var vfW = vw
    var vfH = vh
    if vw / vh > vfAspect {
      vfW = max(1.0, min(vw, (vh * vfAspect).rounded()))
    } else if vw / vh < vfAspect {
      vfH = max(1.0, min(vh, (vw / vfAspect).rounded()))
    }
    let vfWi = Int(vfW.rounded())
    let vfHi = Int(vfH.rounded())
    let vfX = max(0, (Int(vw.rounded()) - vfWi) / 2)
    let vfY = max(0, (Int(vh.rounded()) - vfHi) / 2)
    store.setState(key: "vfPadX", value: "\(vfX)px")
    store.setState(key: "vfPadY", value: "\(vfY)px")
    store.setState(key: "vfFrameW", value: "\(vfWi)px")
    store.setState(key: "vfFrameH", value: "\(vfHi)px")
  }

  // TEMPORARY(S5a->S5b): Notify shared `settings_controller.mjs` when remaining
  // host-side callers mutate backend inputs.
  func updateBackendStatus(_ store: StateStore) {
    syncCreateMediaCapability(store)
    emitHostEvent(["type": "updateBackend"])
  }

  func normalizePhotoOrientation(_ raw: String, viewportWidth: Double, viewportHeight: Double) -> String {
    let s = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if s == "portrait" || s == "3:4" { return "portrait" }
    if s == "landscape" || s == "4:3" { return "landscape" }
    let vw = viewportWidth > 0 ? viewportWidth : 390.0
    let vh = viewportHeight > 0 ? viewportHeight : 844.0
    return vh > vw ? "portrait" : "landscape"
  }

  func computeCenterCropRect(srcWidth: Int, srcHeight: Int, targetAspect: Double) -> (x: Int, y: Int, width: Int, height: Int) {
    let sw = max(1, srcWidth)
    let sh = max(1, srcHeight)
    let srcAspect = Double(sw) / Double(sh)
    var cw = sw
    var ch = sh
    if srcAspect > targetAspect {
      cw = max(1, min(sw, Int((Double(sh) * targetAspect).rounded())))
    } else if srcAspect < targetAspect {
      ch = max(1, min(sh, Int((Double(sw) / targetAspect).rounded())))
    }
    if cw > 2 && cw % 2 == 1 { cw -= 1 }
    if ch > 2 && ch % 2 == 1 { ch -= 1 }
    let x = max(0, (sw - cw) / 2)
    let y = max(0, (sh - ch) / 2)
    return (x, y, cw, ch)
  }

  func cropPngToAspect(_ data: Data, targetAspect: Double) -> Data? {
    guard targetAspect > 0 else { return nil }
    #if canImport(UIKit)
      guard let image = UIImage(data: data) else { return nil }
      let sw = Int((image.size.width * image.scale).rounded())
      let sh = Int((image.size.height * image.scale).rounded())
      let rect = computeCenterCropRect(srcWidth: sw, srcHeight: sh, targetAspect: targetAspect)
      if rect.width == sw && rect.height == sh { return nil }
      let format = UIGraphicsImageRendererFormat()
      format.scale = 1.0
      format.opaque = false
      let renderer = UIGraphicsImageRenderer(size: CGSize(width: rect.width, height: rect.height), format: format)
      return renderer.pngData { _ in
        image.draw(in: CGRect(x: -rect.x, y: -rect.y, width: sw, height: sh))
      }
    #elseif canImport(AppKit)
      guard let image = NSImage(data: data),
        let tiff = image.tiffRepresentation,
        let rep = NSBitmapImageRep(data: tiff)
      else { return nil }
      let sw = rep.pixelsWide
      let sh = rep.pixelsHigh
      let rect = computeCenterCropRect(srcWidth: sw, srcHeight: sh, targetAspect: targetAspect)
      if rect.width == sw && rect.height == sh { return nil }
      guard let dstRep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: rect.width,
        pixelsHigh: rect.height,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0
      ), let ctx = NSGraphicsContext(bitmapImageRep: dstRep) else { return nil }
      NSGraphicsContext.saveGraphicsState()
      NSGraphicsContext.current = ctx
      image.draw(
        in: NSRect(x: -rect.x, y: -rect.y, width: sw, height: sh),
        from: .zero,
        operation: .copy,
        fraction: 1.0
      )
      NSGraphicsContext.restoreGraphicsState()
      return dstRep.representation(using: .png, properties: [:])
    #else
      return nil
    #endif
  }

  func processCapturedImage(
    _ data: Data,
    previewMaxEdge: Double = 1024,
    uploadMaxEdge: Double = 1600
  ) throws -> (width: Int, height: Int, previewPng: Data, uploadPng: Data) {
    #if canImport(UIKit)
      guard let image = UIImage(data: data) else {
        throw StudioError("Could not decode PNG image")
      }
      let pxW = Int((image.size.width * image.scale).rounded())
      let pxH = Int((image.size.height * image.scale).rounded())
      let previewPng = renderScaledPng(image: image, maxEdge: CGFloat(previewMaxEdge)) ?? data
      let uploadPng = renderScaledPng(image: image, maxEdge: CGFloat(uploadMaxEdge)) ?? data
      return (max(1, pxW), max(1, pxH), previewPng, uploadPng)
    #elseif canImport(AppKit)
      guard let image = NSImage(data: data),
        let tiff = image.tiffRepresentation,
        let rep = NSBitmapImageRep(data: tiff)
      else {
        throw StudioError("Could not decode PNG image")
      }
      let png = rep.representation(using: .png, properties: [:]) ?? data
      return (max(1, rep.pixelsWide), max(1, rep.pixelsHigh), png, png)
    #else
      return (1, 1, data, data)
    #endif
  }

  #if canImport(UIKit)
    func renderScaledPng(image: UIImage, maxEdge: CGFloat) -> Data? {
      let srcW = max(1, image.size.width * image.scale)
      let srcH = max(1, image.size.height * image.scale)
      let largest = max(srcW, srcH)
      let factor = largest > maxEdge ? (maxEdge / largest) : 1.0
      let dstSize = CGSize(width: max(1, (srcW * factor).rounded()), height: max(1, (srcH * factor).rounded()))
      let format = UIGraphicsImageRendererFormat()
      format.scale = 1.0
      format.opaque = false
      let renderer = UIGraphicsImageRenderer(size: dstSize, format: format)
      return renderer.pngData { _ in
        image.draw(in: CGRect(origin: .zero, size: dstSize))
      }
    }
  #endif

  func savePhotoToLibraryOrFiles(_ box: StoreBox, filename: String, pngBytes: Data) async {
    #if os(iOS) && canImport(Photos)
      let hasUsageDesc = Bundle.main.object(forInfoDictionaryKey: "NSPhotoLibraryAddUsageDescription") != nil
      if hasUsageDesc {
        let status = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
        if status == .authorized || status == .limited {
          do {
            try await PHPhotoLibrary.shared().performChanges {
              let req = PHAssetCreationRequest.forAsset()
              let opts = PHAssetResourceCreationOptions()
              opts.originalFilename = filename
              req.addResource(with: .photo, data: pngBytes, options: opts)
            }
            showToast(box, "Saved \(filename) to Photos")
            return
          } catch {
            // Fall through to Files fallback.
          }
        }
      }
    #endif
    do {
      let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first
        ?? FileManager.default.temporaryDirectory
      let folder = docs.appendingPathComponent("Three-Live Studio", isDirectory: true)
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      let dest = folder.appendingPathComponent(filename)
      try pngBytes.write(to: dest, options: .atomic)
      showToast(box, "Saved \(filename) to Files")
    } catch {
      showToast(box, "Save failed: \(error.localizedDescription)")
    }
  }
}
