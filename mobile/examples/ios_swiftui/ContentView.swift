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

#if os(iOS)
  import Combine
  import RealityKit
  import SwiftUI
  import ThreeLiveCompiler

  /// Minimal, zero-Aether iOS SDK quickstart: compiles shared Three.js preset scenes on device to
  /// USDZ/GLB, renders them in RealityKit with orbit/tap interactivity, and places them in the room
  /// with ARKit in one tap (AR Quick Look where world tracking is unavailable). For the full interactive editor, see `apps/studio/`.
  @available(iOS 15.0, *)
  public struct ContentView: View {
    private let presets = SampleScenes.presets
    @State private var selectedIndex = 0
    @State private var isCompiling = false
    @State private var statusText: String?
    @State private var eventText: String?
    @State private var errorText: String?
    @State private var usdzData: Data?
    @State private var currentEntity: Entity?
    @State private var sceneBounds: (center: SIMD3<Double>, radius: Double) = (.zero, 1.5)
    @State private var runtimeSession: XRLiveRealityKitSession?
    @State private var inAR = false
    @State private var arHint: String?

    public init() {
      ThreeLiveCapabilities.defaultPolicy = .all
    }

    public var body: some View {
      NavigationView {
        VStack(spacing: 0) {
          ZStack {
            QuickstartViewport(
              entity: currentEntity,
              sceneBounds: sceneBounds,
              runtimeSession: runtimeSession,
              onTapNode: { eventText = "Tapped \($0)" },
              inAR: inAR,
              onARStatus: { status in
                switch status {
                case .searching: arHint = nil
                case .readyToPlace: arHint = "Tap to place"
                case .placed: arHint = "Drag to move • Pinch to scale • Twist to turn"
                }
              }
            )
            .id(inAR)  // An ARView cannot change camera mode, so AR gets a new one.
            if isCompiling { ProgressView().tint(.white) }
          }
          .overlay(alignment: .topLeading) {
            if let statusText { hudPill(statusText).padding(12) }
          }
          .overlay(alignment: .top) {
            if inAR, let arHint { hudPill(arHint).padding(.top, 48) }
          }
          .overlay(alignment: .bottomLeading) {
            if let eventText { hudPill(eventText).padding(12) }
          }

          VStack(spacing: 10) {
            ScrollView(.horizontal, showsIndicators: false) {
              HStack(spacing: 8) {
                ForEach(presets.indices, id: \.self) { index in
                  let active = index == selectedIndex
                  Button(presets[index].name) { selectedIndex = index }
                    .font(.subheadline.weight(active ? .semibold : .regular))
                    .padding(.horizontal, 12)
                    .padding(.vertical, 7)
                    .background(active ? Color.accentColor : Color.secondary.opacity(0.18))
                    .foregroundColor(active ? .white : .primary)
                    .clipShape(Capsule())
                }
              }
            }

            if let errorText {
              Text(errorText).font(.caption).foregroundColor(.red).lineLimit(3)
                .frame(maxWidth: .infinity, alignment: .leading)
            }

            Button {
              if inAR {
                inAR = false
              } else if QuickLookHelper.isARPlacementSupported {
                arHint = nil
                inAR = true
              } else {
                Task { await presentAR() }
              }
            } label: {
              Label(inAR ? "Exit AR" : "View in AR", systemImage: "arkit").frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .disabled(isCompiling || usdzData == nil)
          }
          .padding(12)
        }
        .navigationTitle("Three-Live Quickstart")
        .navigationBarTitleDisplayMode(.inline)
      }
      .navigationViewStyle(.stack)
      .preferredColorScheme(.dark)
      .task(id: selectedIndex) { await loadPreset(selectedIndex) }
      .onDisappear { runtimeSession?.stop() }
    }

    private func hudPill(_ text: String) -> some View {
      Text(text)
        .font(.system(.caption2, design: .monospaced))
        .foregroundColor(.white)
        .padding(.horizontal, 10)
        .padding(.vertical, 5)
        .background(.ultraThinMaterial, in: Capsule())
    }

    @MainActor
    private func loadPreset(_ index: Int) async {
      guard presets.indices.contains(index) else { return }
      isCompiling = true
      errorText = nil
      eventText = nil
      usdzData = nil
      inAR = false
      runtimeSession?.stop()
      runtimeSession = nil
      currentEntity = nil

      let start = DispatchTime.now().uptimeNanoseconds
      do {
        let script = presets[index].script
        let usdz = try await ThreeCompiler.compileUSDZ(script)
        let glb = try await ThreeCompiler.compileGLB(script)
        guard !Task.isCancelled else { return }
        let entity = try await RealityKitHelper.loadEntity(fromUSDZ: usdz)
        guard !Task.isCancelled else { return }

        for anim in entity.availableAnimations { _ = entity.playAnimation(anim.repeat()) }
        if let live = XRLiveRealityKitSession(glbData: glb, root: entity) {
          sceneBounds = live.session.sceneBounds
          live.installStudioLights()
          live.installInputTargets()
          live.onInteractivityEvent = { id, _ in eventText = "Event '\(id)'" }
          live.start()
          runtimeSession = live
        }
        let ms = Double(DispatchTime.now().uptimeNanoseconds - start) / 1e6
        usdzData = usdz
        currentEntity = entity
        statusText = String(format: "%.1f ms • %.1f KB USDZ", ms, Double(usdz.count) / 1024.0)
      } catch {
        if !Task.isCancelled { errorText = error.localizedDescription }
      }
      isCompiling = false
    }

    @MainActor
    private func presentAR() async {
      guard let data = usdzData else { return }
      guard QuickLookHelper.isARPlacementSupported else {
        errorText = "AR Quick Look placement requires a physical device with ARKit."
        return
      }
      guard
        let rootVC = UIApplication.shared.connectedScenes
          .compactMap({ ($0 as? UIWindowScene)?.windows.first(where: \.isKeyWindow)?.rootViewController })
          .first
      else { return }
      do {
        try await QuickLookHelper.presentAR(from: rootVC, usdzData: data)
      } catch {
        errorText = error.localizedDescription
      }
    }
  }

  @available(iOS 15.0, *)
  private struct QuickstartViewport: UIViewRepresentable {
    let entity: Entity?
    let sceneBounds: (center: SIMD3<Double>, radius: Double)
    let runtimeSession: XRLiveRealityKitSession?
    let onTapNode: (String) -> Void
    let inAR: Bool
    let onARStatus: (XRArPlacementController.Status) -> Void

    final class KeyboardARView: ARView {
      var onPresses: (@MainActor (Set<UIPress>, Bool) -> Bool)?
      var onFocusLost: (@MainActor () -> Void)?

      override var canBecomeFirstResponder: Bool { true }

      override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        if onPresses?(presses, true) != true {
          super.pressesBegan(presses, with: event)
        }
      }

      override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        if onPresses?(presses, false) != true {
          super.pressesEnded(presses, with: event)
        }
      }

      override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        onFocusLost?()
        super.pressesCancelled(presses, with: event)
      }

      override func resignFirstResponder() -> Bool {
        onFocusLost?()
        return super.resignFirstResponder()
      }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
      weak var arView: ARView?
      let camera = PerspectiveCamera()
      let pivot = Entity()
      var orbit = XROrbitCameraState()
      var orbitKeyboard = XROrbitKeyboardController()
      var session: XRLiveRealityKitSession?
      var onTapNode: ((String) -> Void)?
      var isDragging = false
      var lastPan: CGPoint = .zero
      var lastTouches = 0
      var updateSub: Cancellable?
      var ar: XRArPlacementController?

      func gestureRecognizer(
        _ a: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith b: UIGestureRecognizer
      ) -> Bool {
        [a, b].contains { $0 is UIPinchGestureRecognizer || $0 is UIRotationGestureRecognizer }
      }

      @MainActor func applyCamera() {
        camera.look(at: SIMD3<Float>(orbit.target), from: SIMD3<Float>(orbit.eye), relativeTo: nil)
        let sz = arView?.bounds.size ?? .zero
        let aspect = (sz.width > 0 && sz.height > 0) ? Double(sz.width / sz.height) : 1.0
        camera.camera.fieldOfViewInDegrees = Float(orbit.effectiveFieldOfViewDeg(aspect: aspect))
        pivot.setTransformMatrix(orbit.modelRootMatrix, relativeTo: nil)
      }

      @MainActor @objc func handleTap(_ r: UITapGestureRecognizer) {
        guard r.state == .ended, let view = arView else { return }
        if !view.isFirstResponder { _ = view.becomeFirstResponder() }
        if ar?.handleTap() == true { return }
        orbit.touch(now: ProcessInfo.processInfo.systemUptime)
        if let hit = session?.nearestPointerHit(at: r.location(in: view), in: view) {
          _ = session?.handleTap(on: hit.entity, hitPoint: hit.position)
          onTapNode?(hit.entity.name.isEmpty ? "mesh" : hit.entity.name)
        }
      }

      @MainActor @objc func handlePan(_ r: UIPanGestureRecognizer) {
        guard let view = arView else { return }
        let loc = r.location(in: view)
        if let ar {
          ar.handlePan(r.state, at: loc)
          return
        }
        let now = ProcessInfo.processInfo.systemUptime
        switch r.state {
        case .began:
          isDragging = true; lastPan = loc; lastTouches = r.numberOfTouches
        case .changed:
          if r.numberOfTouches != lastTouches { lastTouches = r.numberOfTouches }
          else if r.numberOfTouches >= 2 {
            orbit.pan(dx: Double(loc.x - lastPan.x), dy: Double(loc.y - lastPan.y),
                      viewHeight: Double(view.bounds.height), now: now)
          } else {
            orbit.drag(dx: Double(loc.x - lastPan.x), dy: Double(loc.y - lastPan.y), now: now)
          }
          lastPan = loc
        default:
          isDragging = false; orbit.touch(now: now)
        }
      }

      @MainActor @objc func handlePinch(_ r: UIPinchGestureRecognizer) {
        guard r.state == .changed else { return }
        if let ar {
          ar.handlePinch(factor: r.scale)
        } else {
          orbit.pinch(scale: Double(r.scale), now: ProcessInfo.processInfo.systemUptime)
        }
        r.scale = 1.0
      }

      @MainActor @objc func handleRotation(_ r: UIRotationGestureRecognizer) {
        guard r.state == .changed else { return }
        ar?.handleRotation(radians: r.rotation)
        r.rotation = 0
      }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> ARView {
      let view = KeyboardARView(
        frame: .zero, cameraMode: inAR ? .ar : .nonAR, automaticallyConfigureSession: false)
      if !inAR {
        view.environment.background = .color(
          UIColor(red: 0.043, green: 0.071, blue: 0.125, alpha: 1))
        XRLiveRealityKitSession.configureStudioEnvironment(of: view)
      }
      let c = context.coordinator
      view.onPresses = { [weak c, weak view] presses, down in
        guard let c, let view else { return false }
        return c.orbitKeyboard.handlePresses(
          presses,
          down: down,
          orbit: &c.orbit,
          viewHeight: Double(view.bounds.height),
          now: ProcessInfo.processInfo.systemUptime
        )
      }
      view.onFocusLost = { [weak c] in
        c?.orbitKeyboard.clearKeys()
      }
      let camAnchor = AnchorEntity(world: .zero); camAnchor.addChild(c.camera)
      let modelAnchor = AnchorEntity(world: .zero); modelAnchor.addChild(c.pivot)
      if !inAR { view.scene.addAnchor(camAnchor) }
      view.scene.addAnchor(modelAnchor)
      let onPan = #selector(Coordinator.handlePan(_:))
      let pan: UIPanGestureRecognizer =
        inAR
        ? XRArDragGestureRecognizer(target: c, action: onPan)
        : UIPanGestureRecognizer(target: c, action: onPan)
      let pinch = UIPinchGestureRecognizer(target: c, action: #selector(Coordinator.handlePinch(_:)))
      pan.maximumNumberOfTouches = 2; pan.delegate = c; pinch.delegate = c
      view.addGestureRecognizer(UITapGestureRecognizer(target: c, action: #selector(Coordinator.handleTap(_:))))
      view.addGestureRecognizer(pan); view.addGestureRecognizer(pinch)
      if inAR {
        let twist = UIRotationGestureRecognizer(
          target: c, action: #selector(Coordinator.handleRotation(_:)))
        twist.delegate = c
        view.addGestureRecognizer(twist)
      }
      c.arView = view
      c.updateSub = view.scene.subscribe(to: SceneEvents.Update.self) { [weak c, weak view] ev in
        guard let c else { return }
        let dt = min(max(ev.deltaTime, 0), 0.1)
        if let ar = c.ar {
          ar.step()
          c.session?.step(dt: dt)
          return
        }
        let now = ProcessInfo.processInfo.systemUptime
        let vh = Double(view?.bounds.height ?? 600)
        _ = c.orbitKeyboard.step(dt: dt, orbit: &c.orbit, viewHeight: vh, now: now)
        _ = c.orbit.step(dt: dt, now: now, pointerDown: c.isDragging)
        c.applyCamera()
        c.session?.step(dt: dt)
      }
      return view
    }

    static func dismantleUIView(_ view: ARView, coordinator: Coordinator) {
      coordinator.updateSub?.cancel()
      coordinator.ar?.stop()
      coordinator.ar = nil
    }

    func updateUIView(_ view: ARView, context: Context) {
      let c = context.coordinator
      c.session = runtimeSession
      // Lets a tap that just misses a small object still count, and drives head-facing content.
      runtimeSession?.headPoseProvider = { [weak view] in
        view.map { XRPose(matrix: $0.cameraTransform.matrix) }
      }
      c.onTapNode = onTapNode
      guard let entity else { c.pivot.children.removeAll(); return }
      guard c.pivot.children.first !== entity else { return }
      c.pivot.children.removeAll()
      c.pivot.addChild(entity)
      if inAR {
        c.ar?.stop()
        c.pivot.transform = .identity
        let box = entity.visualBounds(relativeTo: c.pivot)
        let ar = XRArPlacementController(
          arView: view, root: c.pivot, center: box.center, halfExtents: box.extents / 2)
        ar.onStatus = onARStatus
        c.ar = ar
        ar.start()
        return
      }
      c.orbit = XROrbitCameraState()
      c.orbit.apply(XRCameraOptions(cameraControls: true, autoRotate: true, autoRotateDelay: 1.5))
      c.orbit.setBounds(center: sceneBounds.center, radius: sceneBounds.radius)
      if let s = runtimeSession?.session {
        c.orbit.setIdealAspect(s.sceneIdealAspect(
          forTarget: c.orbit.hasCustomTarget ? c.orbit.turntablePivot : nil,
          radius: c.orbit.framingRadius, framedFovDeg: c.orbit.framedFieldOfViewDeg))
      }
      c.applyCamera()
    }
  }
#endif
