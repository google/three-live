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
  func registerCameraHandlers2(_ reg: HostFunctionRegistry) {
    reg.register("studio.dismissFrameError") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      postState(StoreBox(rawStore)) { [self] s in
        s.setState(key: "frameAutoError", value: "")
        if readBool(s, "photoOpen", false) {
          syncPhotoStageLayoutOnMain(s, photoWidth: readInt(s, "photoWidth", 0), photoHeight: readInt(s, "photoHeight", 0))
        }
      }
      return nil
    }

    reg.register("studio.resetCamera") { [self] call in
      guard let rawStore = call.stateStore else { return nil }
      let box = StoreBox(rawStore)
      applySelection(box, selections: [])
      postState(box) { [self] s in
        let defOrbit = readStr(s, "defaultCameraOrbit", "")
        let defTarget = readStr(s, "defaultCameraTarget", "")
        let defFov = readStr(s, "defaultFieldOfView", "")
        let defMinFov = readStr(s, "defaultMinFieldOfView", "")
        let defMaxFov = readStr(s, "defaultMaxFieldOfView", "")
        s.setState(key: "navigation", value: "orbit")
        s.setState(key: "pinnedCameraOrbit", value: defOrbit)
        s.setState(key: "pinnedCameraTarget", value: defTarget)
        lock.withLock {
          lastCameraTarget = defTarget.isEmpty ? sceneDefaultTarget : defTarget
          lastWalkPitchDeg = .nan
        }
        s.setState(key: "minFieldOfView", value: defMinFov)
        s.setState(key: "maxFieldOfView", value: defMaxFov)
        s.setState(key: "fieldOfView", value: defFov)
        s.setState(key: "viewerBookmarkName", value: "")
        s.setState(key: "cameraLensShift", value: "0")
        s.setState(key: "hiddenMeshList", value: "[]")
        s.setState(key: "hiddenMeshesStr", value: "")
        s.setState(key: "frameLensMm", value: "0")
        s.setState(key: "frameIsLevel", value: "false")
        s.setState(key: "cameraResetKey", value: String(readInt(s, "cameraResetKey", 0) + 1))
      }
      return nil
    }
  }
}
