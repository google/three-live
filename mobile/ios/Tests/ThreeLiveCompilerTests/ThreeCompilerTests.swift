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
#if canImport(RealityKit) && (!os(tvOS) || compiler(>=6.2))
  import Metal
  import RealityKit
#endif

@testable import ThreeLiveCompiler
@testable import ThreeLiveRuntime

final class ThreeCompilerTests: XCTestCase {

  /// RealityKit mesh/material generation aborts the test process when there is
  /// no GPU (e.g. a standalone `simctl spawn` simulator host), so tests that
  /// build RealityKit entities skip instead of crashing the whole bundle.
  private func requireMetalDevice() throws {
    #if canImport(RealityKit) && (!os(tvOS) || compiler(>=6.2))
      guard MTLCreateSystemDefaultDevice() != nil else {
        throw XCTSkip("RealityKit meshes need a Metal device")
      }
    #endif
  }

  /// A known-good procedural scene, matching the "Torus Knot" preset shipped in the demo.
  private static let validScript = """
    const geometry = new THREE.TorusKnotGeometry(1.0, 0.35, 100, 16);
    const material = new THREE.MeshStandardMaterial({
        color: 0x3388ff,
        metalness: 0.85,
        roughness: 0.2
    });
    const mesh = new THREE.Mesh(geometry, material);
    scene.add(mesh);

    const light = new THREE.DirectionalLight(0xffffff, 1.5);
    light.position.set(5, 5, 5);
    scene.add(light);
    """

  /// Binary GLB containers begin with the ASCII magic `glTF`.
  private static let glbMagic: [UInt8] = [0x67, 0x6C, 0x54, 0x46]

  /// USDZ is an uncompressed ZIP archive, so it begins with the standard ZIP local header.
  private static let zipMagic: [UInt8] = [0x50, 0x4B, 0x03, 0x04]

  // MARK: - Error descriptions

  func testThreeCompilerErrorDescriptions() {
    XCTAssertEqual(
      ThreeCompilerError.compilationFailed("Syntax error on line 4").errorDescription,
      "Three.js compilation failed: Syntax error on line 4"
    )
    XCTAssertEqual(
      ThreeCompilerError.invalidScript("embedded NUL").errorDescription,
      "Script could not be passed to the native compiler: embedded NUL"
    )
    XCTAssertEqual(
      ThreeCompilerError.emptyResult("compile").errorDescription,
      "Native compiler returned an empty buffer from compile"
    )
  }

  // MARK: - Zero-copy Data bridge

  /// Exercises the representation the compiler actually produces.
  ///
  /// Payloads larger than Foundation's inline threshold keep a reference to the backing
  /// allocation, so the deallocator must not run until the `Data` itself is released. This
  /// is the path every real compile output takes.
  func testLargeBufferIsZeroCopyAndDeallocatesOnRelease() {
    var deallocatorCallCount = 0
    var reportedByteCount = -1
    let count = 4096

    let rawPtr = UnsafeMutablePointer<UInt8>.allocate(capacity: count)
    rawPtr.initialize(repeating: 0xAB, count: count)
    rawPtr[0] = 0x67

    autoreleasepool {
      let data = Data(
        bytesNoCopy: rawPtr,
        count: count,
        deallocator: .custom { (ptr, size) in
          deallocatorCallCount += 1
          reportedByteCount = size
          ptr.bindMemory(to: UInt8.self, capacity: count).deallocate()
        }
      )

      XCTAssertEqual(data.count, count)
      XCTAssertEqual(data[0], 0x67)
      XCTAssertEqual(
        deallocatorCallCount, 0,
        "A buffer this size must be referenced, not copied; the deallocator must not "
          + "run while the Data is still alive"
      )
    }

    XCTAssertEqual(
      deallocatorCallCount, 1,
      "The custom deallocator must run exactly once when Data ARC drops to zero"
    )
    XCTAssertEqual(
      reportedByteCount, count,
      "Foundation passes the constructed count to the deallocator. Production code "
        + "must therefore close over Rust's capacity rather than trusting this value."
    )
  }

  /// Documents the small-payload path, which is *not* zero-copy.
  ///
  /// Foundation stores payloads at or below its inline threshold (14 bytes on 64-bit)
  /// directly inside the `Data` value and releases the backing allocation eagerly, so the
  /// deallocator can run before `Data.init` even returns. This test deliberately asserts
  /// only the call count, not the timing, since the threshold is an implementation detail.
  func testSmallBufferIsCopiedAndStillDeallocatedExactlyOnce() {
    var deallocatorCallCount = 0
    let sampleBytes: [UInt8] = [0x67, 0x6C, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00]

    let rawPtr = UnsafeMutablePointer<UInt8>.allocate(capacity: sampleBytes.count)
    rawPtr.initialize(from: sampleBytes, count: sampleBytes.count)

    autoreleasepool {
      let data = Data(
        bytesNoCopy: rawPtr,
        count: sampleBytes.count,
        deallocator: .custom { (ptr, _) in
          deallocatorCallCount += 1
          ptr.bindMemory(to: UInt8.self, capacity: sampleBytes.count).deallocate()
        }
      )

      XCTAssertEqual(Array(data), sampleBytes, "Contents must survive regardless of representation")
    }

    XCTAssertEqual(
      deallocatorCallCount, 1,
      "The custom deallocator must run exactly once, with no double free and no leak"
    )
  }

  // MARK: - Successful compilation

  func testCompileProducesGlbContainer() async throws {
    let glb = try await ThreeCompiler.compile(Self.validScript)

    XCTAssertGreaterThan(
      glb.count, 20, "A GLB container needs at least a 12-byte header and one chunk")
    XCTAssertEqual(
      Array(glb.prefix(4)), Self.glbMagic, "GLB payloads must start with the 'glTF' magic")
  }

  func testCompileUSDZProducesZipContainer() async throws {
    let usdz = try await ThreeCompiler.compileUSDZ(Self.validScript)

    XCTAssertGreaterThan(usdz.count, 20)
    XCTAssertEqual(Array(usdz.prefix(4)), Self.zipMagic, "USDZ is an uncompressed ZIP archive")
  }

  func testGlbToUSDZTranscodesCompilerOutput() async throws {
    let glb = try await ThreeCompiler.compile(Self.validScript)
    let usdz = try await ThreeCompiler.glbToUSDZ(glb)

    XCTAssertGreaterThan(usdz.count, 20)
    XCTAssertEqual(Array(usdz.prefix(4)), Self.zipMagic)
  }

  func testAutomaticUSDZAmbientOcclusionBaking() async throws {
    let cornerScript = """
      const floor = new THREE.Mesh(
        new THREE.BoxGeometry(4, 0.2, 4),
        new THREE.MeshStandardMaterial({ color: 0xffffff })
      );
      floor.position.set(0, -0.1, 0);
      const wall = new THREE.Mesh(
        new THREE.BoxGeometry(4, 2, 0.2),
        new THREE.MeshStandardMaterial({ color: 0xffffff })
      );
      wall.position.set(0, 1.0, -1.9);
      scene.add(floor, wall);
      """

    let usdzOff = try await ThreeCompiler.compileUSDZ(cornerScript, ambientOcclusion: .off)
    let offStr = String(decoding: usdzOff, as: UTF8.self)
    XCTAssertFalse(offStr.contains("primvars:displayColor"))

    let usdzAuto = try await ThreeCompiler.compileUSDZ(cornerScript, ambientOcclusion: .auto)
    XCTAssertEqual(Array(usdzAuto.prefix(4)), Self.zipMagic)
    let autoStr = String(decoding: usdzAuto, as: UTF8.self)
    XCTAssertTrue(autoStr.contains("primvars:displayColor"))
    XCTAssertTrue(autoStr.contains("DisplayColorReader"))

    let glb = try await ThreeCompiler.compile(cornerScript)
    let glbUsdzAuto = try await ThreeCompiler.glbToUSDZ(glb, ambientOcclusion: .auto)
    XCTAssertEqual(Array(glbUsdzAuto.prefix(4)), Self.zipMagic)
    let glbAutoStr = String(decoding: glbUsdzAuto, as: UTF8.self)
    XCTAssertTrue(glbAutoStr.contains("primvars:displayColor"))
    XCTAssertTrue(glbAutoStr.contains("DisplayColorReader"))
  }

  // MARK: - Failure paths

  func testCompileRejectsMalformedScript() async throws {
    do {
      _ = try await ThreeCompiler.compile("invalid javascript syntax {{{")
      XCTFail("Expected malformed JavaScript to be rejected")
    } catch let error as ThreeCompilerError {
      guard case .compilationFailed(let message) = error else {
        return XCTFail("Expected .compilationFailed, got \(error)")
      }
      XCTAssertFalse(message.isEmpty, "Compiler diagnostics must not be empty")
    }
  }

  func testCompileUSDZRejectsMalformedScript() async throws {
    do {
      _ = try await ThreeCompiler.compileUSDZ("invalid javascript syntax {{{")
      XCTFail("Expected malformed JavaScript to be rejected")
    } catch let error as ThreeCompilerError {
      guard case .compilationFailed(let message) = error else {
        return XCTFail("Expected .compilationFailed, got \(error)")
      }
      XCTAssertFalse(message.isEmpty)
    }
  }

  /// A script containing U+0000 must be rejected rather than silently truncated at the
  /// first NUL by the C string boundary.
  func testCompileRejectsScriptWithEmbeddedNullByte() async throws {
    do {
      _ = try await ThreeCompiler.compile("const a = 1;\u{0}const b = 2;")
      XCTFail("Expected a script containing an embedded NUL byte to be rejected")
    } catch let error as ThreeCompilerError {
      guard case .invalidScript(let reason) = error else {
        return XCTFail("Expected .invalidScript, got \(error)")
      }
      XCTAssertTrue(
        reason.contains("NUL"),
        "The diagnostic should name the embedded NUL, got: \(reason)"
      )
    }
  }

  func testGlbToUSDZRejectsEmptyData() async throws {
    do {
      _ = try await ThreeCompiler.glbToUSDZ(Data())
      XCTFail("Expected empty GLB input to be rejected")
    } catch let error as ThreeCompilerError {
      guard case .compilationFailed(let message) = error else {
        return XCTFail("Expected .compilationFailed, got \(error)")
      }
      XCTAssertFalse(message.isEmpty)
    }
  }

  func testGlbToUSDZRejectsGarbageInput() async throws {
    do {
      _ = try await ThreeCompiler.glbToUSDZ(Data(repeating: 0x41, count: 512))
      XCTFail("Expected non-GLB input to be rejected")
    } catch let error as ThreeCompilerError {
      guard case .compilationFailed(let message) = error else {
        return XCTFail("Expected .compilationFailed, got \(error)")
      }
      XCTAssertFalse(message.isEmpty)
    }
  }

  // MARK: - Sandbox Security & Resource Quotas (Parity with Android & Web)

  func testCompileRejectsInfiniteLoopViaOpcodeCeiling() async throws {
    do {
      _ = try await ThreeCompiler.compile("while (true) {}")
      XCTFail("Expected infinite loop to be terminated by the Boa opcode budget")
    } catch let error as ThreeCompilerError {
      guard case .compilationFailed(let message) = error else {
        return XCTFail("Expected .compilationFailed, got \(error)")
      }
      XCTAssertFalse(message.isEmpty)
    }
  }

  func testCompileRejectsOversizedScriptAboveMaxScriptBytes() async throws {
    let oversized = String(repeating: " ", count: 1_048_577) + "const x = 1;"
    do {
      _ = try await ThreeCompiler.compile(oversized)
      XCTFail("Expected script exceeding SECURITY_3D_MAX_SCRIPT_BYTES (1 MiB) to be rejected")
    } catch let error as ThreeCompilerError {
      guard case .compilationFailed(let message) = error else {
        return XCTFail("Expected .compilationFailed, got \(error)")
      }
      XCTAssertTrue(
        message.contains("SECURITY_3D_MAX_SCRIPT_BYTES") || message.contains("exceeds"),
        "Expected quota diagnostic, got: \(message)"
      )
    }
  }

  func testCompileRejectsSceneExceedingVertexQuota() async throws {
    // 1 sphere at 320x320 segments = 321 * 321 = 103,041 vertices (>100,000 total vertices)
    let overQuotaScript = """
      const m = new THREE.Mesh(
        new THREE.SphereGeometry(1, 320, 320),
        new THREE.MeshStandardMaterial()
      );
      scene.add(m);
      """
    do {
      _ = try await ThreeCompiler.compile(overQuotaScript)
      XCTFail("Expected scene exceeding SECURITY_3D_MAX_VERTICES (100,000) to be rejected")
    } catch let error as ThreeCompilerError {
      guard case .compilationFailed(let message) = error else {
        return XCTFail("Expected .compilationFailed, got \(error)")
      }
      XCTAssertTrue(
        message.contains("SECURITY_3D_MAX_VERTICES")
          || message.contains("maximum allowed vertices")
          || message.contains("maximum allowed indices")
          || message.contains("SecurityError"),
        "Expected vertex quota diagnostic, got: \(message)"
      )
    }
  }

  #if canImport(RealityKit) && (!os(tvOS) || compiler(>=6.2))
    func testXRLiveEntityTraitsCodableRoundTrip() throws {
      let json = """
        {
          "grabbable": true,
          "billboard": "capsule",
          "anchor": "plane",
          "follow": "lazy",
          "followDistance": 1.25,
          "physics": "dynamic",
          "restitution": 0.75,
          "mass": 2.0
        }
        """.data(using: .utf8)!
      let decoded = try JSONDecoder().decode(XRLiveEntityTraits.self, from: json)
      XCTAssertEqual(decoded.grabbable, true)
      XCTAssertEqual(decoded.billboard, "capsule")
      XCTAssertEqual(decoded.anchor, "plane")
      XCTAssertEqual(decoded.follow, "lazy")
      XCTAssertEqual(decoded.followDistance, 1.25)
      XCTAssertEqual(decoded.physics, "dynamic")
      XCTAssertEqual(decoded.restitution, 0.75)
      XCTAssertEqual(decoded.mass, 2.0)

      let reencoded = try JSONEncoder().encode(decoded)
      let roundTripped = try JSONDecoder().decode(XRLiveEntityTraits.self, from: reencoded)
      XCTAssertEqual(decoded, roundTripped)
    }

    @MainActor
    func testOutlineAddsFrontFaceCulledShellAndRemovesIt() throws {
      #if compiler(>=6.0)
        guard #available(iOS 18.0, macOS 15.0, visionOS 2.0, tvOS 26.0, *) else {
          throw XCTSkip(
            "Outline shells need front-face culling (iOS 18, macOS 15, tvOS 26, visionOS 2)")
        }
        try requireMetalDevice()
        let model = ModelEntity(
          mesh: .generateBox(size: 0.5), materials: [SimpleMaterial()])
        RealityKitHelper.applyOutline(XRLiveOutline(color: "#ff0000"), to: model)

        let shells = model.children.filter { RealityKitHelper.isOutlineShell($0) }
        XCTAssertEqual(shells.count, 1)
        let shell = try XCTUnwrap(shells.first as? ModelEntity)
        XCTAssertGreaterThan(shell.scale.x, 1)
        let material = try XCTUnwrap(shell.model?.materials.first as? UnlitMaterial)
        XCTAssertEqual(material.faceCulling, .front)

        RealityKitHelper.removeOutline(from: model)
        XCTAssertFalse(model.children.contains { RealityKitHelper.isOutlineShell($0) })
      #else
        throw XCTSkip("Outline shells need the Swift 6 SDKs")
      #endif
    }

    @MainActor
    func testMakeTextureKeepsRawBytesAndColorAlpha() throws {
      guard #available(tvOS 26.0, *) else {
        throw XCTSkip("RealityKit requires tvOS 26")
      }
      guard let device = MTLCreateSystemDefaultDevice(), let queue = device.makeCommandQueue()
      else {
        throw XCTSkip("Reading textures back needs a Metal device")
      }
      // Straight-alpha RGBA with varied channels and alpha, so byte order, alpha handling and
      // the semantic all show up in the read-back bytes.
      let size = 8
      var rgba = [UInt8](repeating: 0, count: size * size * 4)
      for i in 0..<(size * size) {
        rgba[i * 4] = UInt8(truncatingIfNeeded: i * 4)
        rgba[i * 4 + 1] = UInt8(truncatingIfNeeded: 255 - i * 3)
        rgba[i * 4 + 2] = UInt8(truncatingIfNeeded: i * 37)
        rgba[i * 4 + 3] = i.isMultiple(of: 2) ? 255 : 128
      }
      func readBack(_ semantic: TextureResource.Semantic) throws -> [UInt8] {
        let texture = try XCTUnwrap(
          XRSpatialRealityKitFeatures.makeTexture(rgba: rgba, size: size, semantic: semantic))
        XCTAssertEqual(texture.width, size)
        XCTAssertEqual(texture.height, size)
        // Private texture, then a blit into a shared buffer: every Metal GPU supports both
        // (macOS on Intel and AMD has no shared-storage textures).
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(
          pixelFormat: .rgba8Unorm, width: size, height: size, mipmapped: false)
        descriptor.usage = [.shaderRead, .shaderWrite]
        descriptor.storageMode = .private
        let target = try XCTUnwrap(device.makeTexture(descriptor: descriptor))
        try texture.copy(to: target)
        let bytesPerRow = size * 4
        let buffer = try XCTUnwrap(
          device.makeBuffer(length: bytesPerRow * size, options: .storageModeShared))
        let commands = try XCTUnwrap(queue.makeCommandBuffer())
        let blit = try XCTUnwrap(commands.makeBlitCommandEncoder())
        blit.copy(
          from: target, sourceSlice: 0, sourceLevel: 0, sourceOrigin: MTLOrigin(),
          sourceSize: MTLSize(width: size, height: size, depth: 1), to: buffer,
          destinationOffset: 0, destinationBytesPerRow: bytesPerRow,
          destinationBytesPerImage: bytesPerRow * size)
        blit.endEncoding()
        commands.commit()
        commands.waitUntilCompleted()
        return [UInt8](UnsafeRawBufferPointer(start: buffer.contents(), count: buffer.length))
      }
      // Raw data (the contact shadow's opacity mask) comes back byte for byte.
      XCTAssertEqual(try readBack(.raw), rgba)
      // Color data (the splat falloff) is color-managed: RGB changes, alpha does not.
      let color = try readBack(.color)
      XCTAssertNotEqual(color, rgba)
      XCTAssertEqual(
        stride(from: 3, to: color.count, by: 4).map { color[$0] },
        stride(from: 3, to: rgba.count, by: 4).map { rgba[$0] })
    }

    /// A tap on a ball behind `pointerEvents: 'none'` glass tosses that ball, not every ball.
    @MainActor
    func testTapsPassThroughPointerEventsNoneToTheBallBehind() async throws {
      guard #available(tvOS 26.0, *) else {
        throw XCTSkip("RealityKit requires tvOS 26")
      }
      try requireMetalDevice()
      let script = """
        const add = (name, geometry, x, z, xr) => {
          const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
          mesh.name = name;
          mesh.position.set(x, 0, z);
          mesh.userData.xr = xr;
          scene.add(mesh);
        };
        add('Glass', new THREE.BoxGeometry(2, 2, 0.02), 0, 1, {collider: false, pointerEvents: 'none'});
        add('Ball_1', new THREE.SphereGeometry(0.1), 0, 0, {physics: 'dynamic'});
        add('Ball_2', new THREE.SphereGeometry(0.1), 0.6, 0, {physics: 'dynamic'});
        """
      let usdz = try await ThreeCompiler.compileUSDZ(script)
      let glb = try await ThreeCompiler.compileGLB(script)
      let root = try await RealityKitHelper.loadEntity(fromUSDZ: usdz)
      let live = try XCTUnwrap(XRLiveRealityKitSession(glbData: glb, root: root))
      let glass = try XCTUnwrap(live.entity(forNode: 0))
      let ball = try XCTUnwrap(live.entity(forNode: 1))
      XCTAssertEqual(glass.name, "Glass")
      XCTAssertEqual(ball.name, "Ball_1")

      // Every entity on a ray from +Z toward the ball, nearest last to prove order is not assumed.
      let hits = [ball, glass].map { e in
        (entity: e, distance: 5 - e.visualBounds(relativeTo: nil).max.z)
      }
      XCTAssertLessThan(hits[1].distance, hits[0].distance, "The glass is in front of the ball")
      let hit = try XCTUnwrap(
        live.nearestPointerHit(in: hits, entity: { $0.entity }, distance: { $0.distance }))
      XCTAssertTrue(hit.entity === ball)
      XCTAssertNil(
        live.nearestPointerHit(in: [hits[1]], entity: { $0.entity }, distance: { $0.distance }))

      func height(_ node: Int) -> Float {
        live.session.nodeTransform(at: node)?.translation.y ?? .nan
      }
      live.step(dt: 1.0 / 60.0)
      let before = [height(1), height(2)]
      XCTAssertFalse(live.handleTap(on: glass), "The glass must not take the tap")
      XCTAssertFalse(live.handleHover(on: glass, hovered: true))
      XCTAssertTrue(live.handleTap(on: hit.entity))
      live.step(dt: 1.0 / 60.0)
      XCTAssertGreaterThan(height(1) - before[0], height(2) - before[1] + 0.03)
    }

    /// Tapping the floor or table tosses the balls, so taps must be able to hit them.
    @MainActor
    func testEverythingTappableInAPhysicsSceneHasACollisionShape() async throws {
      guard #available(tvOS 26.0, *) else {
        throw XCTSkip("RealityKit requires tvOS 26")
      }
      try requireMetalDevice()
      func tappable(ballTraits: String) async throws -> [String: Bool] {
        let script = """
          const add = (name, geometry, y, xr) => {
            const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
            mesh.name = name;
            mesh.position.y = y;
            if (xr) mesh.userData.xr = xr;
            scene.add(mesh);
          };
          add('Floor', new THREE.BoxGeometry(3, 0.1, 3), -1);
          add('Table', new THREE.CylinderGeometry(0.6, 0.6, 0.1), 0);
          add('Glass', new THREE.BoxGeometry(1, 1, 0.02), 0.5, {collider: false, pointerEvents: 'none'});
          add('Ball', new THREE.SphereGeometry(0.1), 1, \(ballTraits));
          """
        let usdz = try await ThreeCompiler.compileUSDZ(script)
        let glb = try await ThreeCompiler.compileGLB(script)
        let root = try await RealityKitHelper.loadEntity(fromUSDZ: usdz)
        let live = try XCTUnwrap(XRLiveRealityKitSession(glbData: glb, root: root))
        live.installInputTargets()
        func hasShape(_ e: Entity) -> Bool {
          e.components.has(CollisionComponent.self) || e.children.contains(where: hasShape)
        }
        var out: [String: Bool] = [:]
        for entity in live.entitiesByNode.values { out[entity.name] = hasShape(entity) }
        return out
      }
      let physics = try await tappable(ballTraits: "{physics: 'dynamic'}")
      XCTAssertEqual(physics, ["Floor": true, "Table": true, "Glass": false, "Ball": true])
      let still = try await tappable(ballTraits: "undefined")
      XCTAssertEqual(still, ["Floor": false, "Table": false, "Glass": false, "Ball": false])
    }

    @MainActor
    func testWorkbenchAndBallpitLoadInRealityKit() async throws {
      guard #available(tvOS 26.0, *) else {
        throw XCTSkip("RealityKit requires tvOS 26")
      }
      try requireMetalDevice()
      let workbenchScript = """
        const base = new THREE.Mesh(
          new THREE.CylinderGeometry(0.9, 1.0, 0.08, 36),
          new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.3, metalness: 0.5 })
        );
        base.name = 'Workbench_Pedestal';
        base.position.set(0, -0.65, 0);
        scene.add(base);

        const artifact = new THREE.Mesh(
          new THREE.TorusKnotGeometry(0.28, 0.085, 96, 20),
          new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.15, metalness: 0.75 })
        );
        artifact.name = 'Torus_Knot_Artifact';
        artifact.position.set(-0.45, 0.1, 0);
        artifact.userData.xr = {
          traits: ['grab', 'scale'],
          anchor: 'table'
        };
        artifact.userData.interactivity = {
          onSelect: { action: 'toggleTransform', scale: [1.3, 1.3, 1.3], duration: 0.35 }
        };
        scene.add(artifact);

        const gem = new THREE.Mesh(
          new THREE.CylinderGeometry(0, 0.24, 0.42, 6),
          new THREE.MeshStandardMaterial({ color: 0xa855f7, roughness: 0.2, metalness: 0.4 })
        );
        gem.name = 'Billboard_Gem';
        gem.position.set(0.45, 0.15, 0);
        gem.userData.xr = {
          traits: ['grab', 'billboard'],
          anchor: 'table'
        };
        gem.userData.interactivity = {
          onSelect: { action: 'toggleTransform', scale: [1.3, 1.3, 1.3], duration: 0.3 }
        };
        scene.add(gem);

        const orb = new THREE.Mesh(
          new THREE.SphereGeometry(0.14, 24, 24),
          new THREE.MeshStandardMaterial({ color: 0x22c55e, roughness: 0.2, metalness: 0.3 })
        );
        orb.name = 'Dynamic_Orbiter';
        orb.position.set(0, 0.55, 0);
        orb.userData.xr = {
          physics: 'dynamic',
          traits: ['grab', 'scale']
        };
        scene.add(orb);
        """
      let usdz = try await ThreeCompiler.compileUSDZ(workbenchScript)
      let glb = try await ThreeCompiler.compileGLB(workbenchScript)
      let entity = try await RealityKitHelper.loadEntity(fromUSDZ: usdz)
      let modelAnchor = AnchorEntity(world: [0, 0, 0])
      modelAnchor.addChild(entity)
      let live = try XCTUnwrap(XRLiveRealityKitSession(glbData: glb, root: entity))
      live.installInputTargets()
      live.headPoseProvider = { XRPose(position: SIMD3<Float>(0, 1.2, 3.5)) }
      live.start()
      for _ in 0..<10 {
        live.step(dt: 1.0 / 60.0)
      }

      // Verify that USD-imported AnchoringComponent was stripped from Root and all descendants
      // so RealityKit does not deactivate the hierarchy in .nonAR studio mode.
      func assertNoAnchoring(_ e: Entity) {
        XCTAssertFalse(
          e.components.has(AnchoringComponent.self),
          "Entity '\(e.name)' must not retain a nested USD AnchoringComponent"
        )
        XCTAssertTrue(e.isEnabled, "Entity '\(e.name)' must remain enabled")
        for c in e.children {
          assertNoAnchoring(c)
        }
      }
      for child in modelAnchor.children {
        assertNoAnchoring(child)
      }

      XCTAssertEqual(live.session.nodeCount, 4)
      let expectedNames = [
        "Workbench_Pedestal",
        "Torus_Knot_Artifact",
        "Billboard_Gem",
        "Dynamic_Orbiter",
      ]
      for (index, expectedName) in expectedNames.enumerated() {
        let bound = try XCTUnwrap(
          live.entity(forNode: index),
          "Expected entity bound to node \(index) (\(expectedName))"
        )
        XCTAssertEqual(bound.name, expectedName)
        let vb = bound.visualBounds(recursive: true, relativeTo: modelAnchor)
        XCTAssertGreaterThan(
          vb.extents.x, 0.05,
          "Mesh '\(expectedName)' must have non-empty visual bounds"
        )
        XCTAssertGreaterThan(
          vb.extents.y, 0.05,
          "Mesh '\(expectedName)' must have non-empty visual bounds"
        )
      }
    }

    /// `userData.xr.outline` renders through `XRLiveRealityKitSession` (not only through
    /// `RealityKitHelper.applyXRTraits`), and session material changes never repaint the rim.
    @MainActor
    func testRealityKitSessionRendersOutlineTraits() async throws {
      // Outline shells need front-face culling (iOS 18 / macOS 15 / visionOS 2 SDKs);
      // RealityKit on tvOS starts at tvOS 26.
      #if compiler(>=6.0)
        guard #available(iOS 18.0, macOS 15.0, visionOS 2.0, tvOS 26.0, *) else {
          throw XCTSkip("Outline shells need front-face culling")
        }
      #else
        throw XCTSkip("Outline shells need front-face culling")
      #endif
      try requireMetalDevice()
      let script = """
        const orb = new THREE.Mesh(
          new THREE.SphereGeometry(0.1, 16, 16),
          new THREE.MeshStandardMaterial({ color: 0x38bdf8 })
        );
        orb.name = 'Outlined_Orb';
        orb.userData.xr = { outline: { color: '#22c55e', thickness: 0.025 } };
        orb.userData.interactivity = {
          onSelect: [
            { action: 'cycleMaterialColor', colors: [[1, 0, 0, 1], [0.9, 0, 0, 1]], duration: 0.1 }
          ]
        };
        scene.add(orb);

        const box = new THREE.Mesh(
          new THREE.BoxGeometry(0.2, 0.2, 0.2),
          new THREE.MeshStandardMaterial({ color: 0xa855f7 })
        );
        box.name = 'Plain_Box';
        box.position.set(0.5, 0, 0);
        scene.add(box);
        """
      let usdz = try await ThreeCompiler.compileUSDZ(script)
      let glb = try await ThreeCompiler.compileGLB(script)
      let entity = try await RealityKitHelper.loadEntity(fromUSDZ: usdz)
      let live = try XCTUnwrap(XRLiveRealityKitSession(glbData: glb, root: entity))

      func shells(under e: Entity) -> [Entity] {
        (RealityKitHelper.isOutlineShell(e) ? [e] : []) + e.children.flatMap { shells(under: $0) }
      }
      func srgb(_ material: Material?) -> SIMD3<Float>? {
        let tint: XRPlatformColor
        if let m = material as? UnlitMaterial {
          tint = m.color.tint
        } else if let m = material as? PhysicallyBasedMaterial {
          tint = m.baseColor.tint
        } else if let m = material as? SimpleMaterial {
          tint = m.color.tint
        } else {
          return nil
        }
        guard
          let space = CGColorSpace(name: CGColorSpace.sRGB),
          let c = tint.cgColor.converted(to: space, intent: .defaultIntent, options: nil)?
            .components, c.count >= 3
        else { return nil }
        return SIMD3(Float(c[0]), Float(c[1]), Float(c[2]))
      }
      func assertRimColor(_ shell: Entity, _ message: String) throws {
        let model = try XCTUnwrap(shell.components[ModelComponent.self])
        XCTAssertTrue(model.materials.first is UnlitMaterial, message)
        let rgb = try XCTUnwrap(srgb(model.materials.first), message)
        let expected = SIMD3<Float>(0x22, 0xc5, 0x5e) / 255
        XCTAssertLessThan(simd_length(rgb - expected), 0.02, "\(message): got \(rgb)")
      }

      let orb = try XCTUnwrap(live.entity(forNode: 0))
      let box = try XCTUnwrap(live.entity(forNode: 1))
      XCTAssertEqual(orb.name, "Outlined_Orb")
      let orbShells = shells(under: orb)
      XCTAssertFalse(orbShells.isEmpty, "Session must add an outline shell to the outlined node")
      XCTAssertTrue(shells(under: box).isEmpty, "Nodes without an outline trait get no shell")
      for shell in orbShells {
        try assertRimColor(shell, "Rim uses the outline color")
      }

      // The selectable orb gets collision for taps, but its enlarged shell never takes the hit.
      live.installInputTargets()
      XCTAssertTrue(
        ([orb] + orb.children).contains {
          !RealityKitHelper.isOutlineShell($0) && $0.components.has(CollisionComponent.self)
        })
      for shell in orbShells {
        XCTAssertFalse(shell.components.has(CollisionComponent.self), "Shells must not take hits")
      }

      // A select-driven material change recolors the orb but must leave the rim alone.
      live.start()
      XCTAssertTrue(live.handleTap(on: orb))
      for _ in 0..<30 {
        live.step(dt: 1.0 / 60.0)
      }
      let orbModel = try XCTUnwrap(
        ([orb] + orb.children).lazy.compactMap { $0.components[ModelComponent.self] }.first)
      let orbColor = try XCTUnwrap(srgb(orbModel.materials.first))
      XCTAssertGreaterThan(orbColor.x, 0.8, "cycleMaterialColor must recolor the orb: \(orbColor)")
      for shell in shells(under: orb) {
        try assertRimColor(shell, "Material changes must not repaint the rim")
      }

      // Re-binding the same hierarchy neither duplicates shells nor binds a shell as a node.
      live.stop()
      let again = try XCTUnwrap(XRLiveRealityKitSession(glbData: glb, root: entity))
      XCTAssertEqual(shells(under: orb).count, orbShells.count)
      XCTAssertTrue(again.entity(forNode: 0) === orb)
      XCTAssertTrue(again.entity(forNode: 1) === box)
    }
  #endif

  // MARK: - Pluggable ThreeCompilerBackend & Boa-free ThreeLiveKernels C ABI

  private final class RecordingBackend: ThreeCompilerBackend, @unchecked Sendable {
    private let lock = NSLock()
    var lastGLBScript: String?
    var lastUSDZScript: String?
    var lastTranscodedGLBCount: Int = 0
    var lastAIRequest: String?

    func compileToGLBSync(_ script: String) throws -> Data {
      lock.lock()
      lastGLBScript = script
      lock.unlock()
      return Data([0x67, 0x6C, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00])
    }

    func compileToUSDZSync(_ script: String) throws -> Data {
      lock.lock()
      lastUSDZScript = script
      lock.unlock()
      return Data([0x50, 0x4B, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00])
    }

    func glbToUSDZSync(_ glbData: Data) throws -> Data {
      lock.lock()
      lastTranscodedGLBCount = glbData.count
      lock.unlock()
      return Data([0x50, 0x4B, 0x03, 0x04, 0xFF, 0x00, 0x00, 0x00])
    }

    private func recordAIRequest(_ request: String) {
      lock.lock()
      lastAIRequest = request
      lock.unlock()
    }

    func aiCall(_ request: String, onCompilerThread: Bool) async throws -> String {
      recordAIRequest(request)
      return "{\"ok\":true,\"onCompilerThread\":\(onCompilerThread)}"
    }
  }

  func testCustomBackendDelegationCapabilityGatesAndRestore() async throws {
    let mock = RecordingBackend()
    ThreeCompiler.setBackend(mock)
    defer { ThreeCompiler.setBackend(nil) }

    XCTAssertTrue(ThreeCompiler.backend as AnyObject? === mock)

    let glb = try await ThreeCompiler.compile("const custom = 1;")
    XCTAssertEqual(Array(glb.prefix(4)), Self.glbMagic)
    XCTAssertEqual(mock.lastGLBScript, "const custom = 1;")

    let usdz = try await ThreeCompiler.compileUSDZ("const customUsd = 2;")
    XCTAssertEqual(Array(usdz.prefix(4)), Self.zipMagic)
    XCTAssertEqual(mock.lastUSDZScript, "const customUsd = 2;")

    let transcoded = try await ThreeCompiler.glbToUSDZ(glb)
    XCTAssertEqual(Array(transcoded.prefix(4)), Self.zipMagic)
    XCTAssertEqual(mock.lastTranscodedGLBCount, glb.count)

    let aiReply = try await ThreeCompiler.aiCall("{\"op\":\"ping\"}", onCompilerThread: false)
    XCTAssertEqual(mock.lastAIRequest, "{\"op\":\"ping\"}")
    XCTAssertTrue(aiReply.contains("\"ok\":true"))

    // Capability enforcement must run before delegating to the custom backend.
    mock.lastGLBScript = nil
    do {
      _ = try await ThreeCompiler.compile("const blocked = 1;", capabilities: .zero)
      XCTFail("Expected scripts=false policy to block compilation before reaching backend")
    } catch {}
    XCTAssertNil(mock.lastGLBScript)

    // Embedded NUL validation must also run before delegating to the custom backend.
    do {
      _ = try await ThreeCompiler.compile("const bad = 1;\u{0}")
      XCTFail("Expected embedded NUL byte to be rejected")
    } catch let error as ThreeCompilerError {
      guard case .invalidScript = error else {
        return XCTFail("Expected .invalidScript, got \(error)")
      }
    }
    XCTAssertNil(mock.lastGLBScript)

    // Restoring nil falls back to NativeThreeCompilerBackend automatically.
    ThreeCompiler.setBackend(nil)
    XCTAssertTrue(ThreeCompiler.backend is NativeThreeCompilerBackend)
    let nativeGlb = try await ThreeCompiler.compile(Self.validScript)
    XCTAssertEqual(Array(nativeGlb.prefix(4)), Self.glbMagic)
  }

  func testPluggableCompilerExtensionsRegistryAndNativeCompilation() async throws {
    final class RecordingExtBackend: ThreeCompilerBackend, @unchecked Sendable {
      private let lock = NSLock()
      private var _registered: [CompilerExtension] = []
      private var _unregistered: [String] = []
      private var _cleared = 0
      private var _defaultKits: [Bool] = []
      private var _rejectNext = false
      private var _observedInCallback: [[CompilerExtension]] = []

      var registered: [CompilerExtension] {
        lock.lock()
        defer { lock.unlock() }
        return _registered
      }
      var observedInCallback: [[CompilerExtension]] {
        lock.lock()
        defer { lock.unlock() }
        return _observedInCallback
      }
      var unregistered: [String] {
        lock.lock()
        defer { lock.unlock() }
        return _unregistered
      }
      var cleared: Int {
        lock.lock()
        defer { lock.unlock() }
        return _cleared
      }
      var defaultKits: [Bool] {
        lock.lock()
        defer { lock.unlock() }
        return _defaultKits
      }
      func setRejectNext(_ v: Bool) {
        lock.lock()
        defer { lock.unlock() }
        _rejectNext = v
      }

      func compileToGLBSync(_ script: String) throws -> Data { Data() }
      func compileToUSDZSync(_ script: String) throws -> Data { Data() }
      func glbToUSDZSync(_ glbData: Data) throws -> Data { Data() }
      func aiCall(_ request: String, onCompilerThread: Bool) async throws -> String { "{}" }
      func registerExtension(_ ext: CompilerExtension) throws {
        // Reentrant read must NOT deadlock and must observe the newly committed extension.
        let snapshot = ThreeCompiler.registeredExtensions
        lock.lock()
        defer { lock.unlock() }
        _observedInCallback.append(snapshot)
        if _rejectNext {
          _rejectNext = false
          throw ThreeCompilerError.compilationFailed("rejected")
        }
        _registered.append(ext)
      }
      func unregisterExtension(named name: String) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        _unregistered.append(name)
        return true
      }
      func clearExtensions() {
        lock.lock()
        defer { lock.unlock() }
        _cleared += 1
      }
      func setDefaultKitsEnabled(_ enabled: Bool) {
        lock.lock()
        defer { lock.unlock() }
        _defaultKits.append(enabled)
      }
    }

    defer {
      ThreeCompiler.setBackend(nil)
      ThreeCompiler.clearExtensions()
      ThreeCompiler.setDefaultKitsEnabled(true)
    }

    // 1. Registry validation, replace-in-place, rollback, and setBackend sync.
    let rec = RecordingExtBackend()
    ThreeCompiler.setBackend(rec)
    XCTAssertThrowsError(try ThreeCompiler.registerExtension(name: "  ", script: "1;"))
    XCTAssertThrowsError(try ThreeCompiler.registerExtension(name: "bad\u{0}name", script: "1;"))
    XCTAssertThrowsError(
      try ThreeCompiler.registerExtension(name: String(repeating: "a", count: 129), script: "1;"))
    XCTAssertThrowsError(try ThreeCompiler.registerExtension(name: "ok", script: "   "))
    XCTAssertThrowsError(try ThreeCompiler.registerExtension(name: "ok", script: "var x='\u{0}';"))

    try ThreeCompiler.registerExtension(name: " acme ", script: "/* v1 */")
    try ThreeCompiler.registerExtension(name: "acme", script: "/* v2 */")
    XCTAssertEqual(
      ThreeCompiler.registeredExtensions,
      [CompilerExtension(name: "acme", script: "/* v2 */")]
    )
    XCTAssertEqual(
      rec.observedInCallback.last,
      [CompilerExtension(name: "acme", script: "/* v2 */")]
    )
    rec.setRejectNext(true)
    XCTAssertThrowsError(try ThreeCompiler.registerExtension(name: "fail", script: "1;"))
    XCTAssertEqual(ThreeCompiler.registeredExtensions.count, 1)

    ThreeCompiler.setDefaultKitsEnabled(false)
    XCTAssertFalse(ThreeCompiler.defaultKitsEnabled)
    let rec2 = RecordingExtBackend()
    ThreeCompiler.setBackend(rec2)
    XCTAssertEqual(rec2.cleared, 1)
    XCTAssertEqual(rec2.defaultKits, [false])
    XCTAssertEqual(rec2.registered, [CompilerExtension(name: "acme", script: "/* v2 */")])
    XCTAssertTrue(ThreeCompiler.unregisterExtension(named: "acme"))
    XCTAssertTrue(ThreeCompiler.registeredExtensions.isEmpty)
    ThreeCompiler.clearExtensions()
    XCTAssertEqual(rec2.cleared, 2)
    // Restoring default state and swapping to a new backend still syncs clear + defaultKits=true.
    ThreeCompiler.setDefaultKitsEnabled(true)
    let rec3 = RecordingExtBackend()
    ThreeCompiler.setBackend(rec3)
    XCTAssertEqual(rec3.cleared, 1)
    XCTAssertEqual(rec3.defaultKits, [true])
    XCTAssertTrue(rec3.registered.isEmpty)

    // 2. Native Rust+Boa backend end-to-end: disable default kits, register custom kit, compile.
    ThreeCompiler.setBackend(nil)
    ThreeCompiler.setDefaultKitsEnabled(false)
    let mechScript = """
      scene.add(new THREE.Mesh(
        new THREE.Mechanical.SpurGearGeometry({ teeth: 12, module: 0.04, thickness: 0.05 }),
        new THREE.MeshStandardMaterial()
      ));
      """
    do {
      _ = try await ThreeCompiler.compile(mechScript)
      XCTFail("Expected THREE.Mechanical to fail when defaultKitsEnabled is false")
    } catch {}

    let customExt = """
      ThreeEngine.registerExtension(function(T, reg) {
        class TokenGeometry extends T.BoxGeometry {
          constructor(s) { super(s || 0.2, 0.1, s || 0.2); }
        }
        if (!reg.authorNamespace) reg.authorNamespace = {};
        reg.authorNamespace.CustomSwiftKit = { TokenGeometry };
      }, 'custom-swift-kit');
      """
    try ThreeCompiler.registerExtension(name: "custom-swift-kit", script: customExt)
    let customGlb = try await ThreeCompiler.compile(
      "scene.add(new THREE.Mesh(new THREE.CustomSwiftKit.TokenGeometry(0.4), new THREE.MeshStandardMaterial()));"
    )
    XCTAssertEqual(Array(customGlb.prefix(4)), Self.glbMagic)

    ThreeCompiler.clearExtensions()
    ThreeCompiler.setDefaultKitsEnabled(true)
    let restoredGlb = try await ThreeCompiler.compile(mechScript)
    XCTAssertEqual(Array(restoredGlb.prefix(4)), Self.glbMagic)
  }

  func testOptionalPluginNamespaceProbeDoesNotThrowTL110() async throws {
    ThreeCompiler.setBackend(nil)
    ThreeCompiler.setDefaultKitsEnabled(false)
    defer { ThreeCompiler.setDefaultKitsEnabled(true) }

    let probeScript = """
      const hasAO = Boolean(THREE.AOBaker);
      const hasLand = Boolean(THREE.Landscape);
      const box = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshStandardMaterial({ color: hasAO || hasLand ? 0x228833 : 0x336699 })
      );
      box.name = 'ProbeBox';
      scene.add(box);
      """
    let glb = try await ThreeCompiler.compile(probeScript)
    XCTAssertEqual(Array(glb.prefix(4)), Self.glbMagic)
  }

  func testTrustedLimitsProfileAllowsLargerLocalScenesWhileDefaultStaysStrict() async throws {
    ThreeCompiler.setBackend(nil)
    let bigScript = """
      const geo = new THREE.SphereGeometry(1, 350, 350);
      const mat = new THREE.MeshStandardMaterial({ color: 0x336699 });
      scene.add(new THREE.Mesh(geo, mat));
      """
    // Default compile() stays hard-pinned to strict and rejects >100k vertices
    do {
      _ = try await ThreeCompiler.compile(bigScript)
      XCTFail("Expected default ThreeCompiler.compile to enforce strict 100k vertex cap")
    } catch {}

    // Trusted compileTrusted(..., limits: .web) succeeds for trusted local scenes
    let glb = try await ThreeCompiler.compileTrusted(bigScript, limits: .web)
    XCTAssertEqual(Array(glb.prefix(4)), Self.glbMagic)

    // Subsequent default compile() on the SAME warm thread must tighten back to strict
    do {
      _ = try await ThreeCompiler.compile(bigScript)
      XCTFail("Expected warm compiler VM to tighten back to strict after compileTrusted(.web)")
    } catch {}

    let smallScript = "scene.add(new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshStandardMaterial()));"
    let usdz = try await ThreeCompiler.compileUSDZTrusted(smallScript, limits: .web)
    XCTAssertEqual(Array(usdz.prefix(4)), [0x50, 0x4B, 0x03, 0x04])
  }

  func testPhase4KitArchitectureAndInteriorPolishCompileAndToggle() async throws {
    ThreeCompiler.setBackend(nil)
    let script = """
      const rail = new THREE.Mesh(
        new THREE.Architecture.RailingGeometry({
          style: 'cable',
          path: [[0, 0, 0], [2.4, 0, 0], [2.4, 0, 2.0], [4.4, -1.0, 2.0]],
        }),
        new THREE.MeshStandardMaterial({ color: 0x333333 })
      );
      scene.add(rail);
      const oculus = THREE.Architecture.createWindowGroup({
        name: 'OculusWin', style: 'round', width: 1.4, wallDepth: 0.28,
        exteriorFinish: 0x22252a, interiorFinish: 0xd8c3a5
      });
      scene.add(oculus);
      const garage = THREE.Architecture.createDoorGroup({
        name: 'GarageMain', operation: 'sectional', style: 'vision-lite',
        width: 4.8, height: 2.2, sections: 4, duration: 1.0
      });
      scene.add(garage);
      const vanity = THREE.Interior.createVanityGroup({
        name: 'BathVanity', width: 1.2,
        mirror: { medicineCabinet: true, frontLit: true, recessed: true }
      });
      scene.add(vanity);
      const run = THREE.Interior.createCabinetRunGroup({
        name: 'KitchenRun', continuousToeKick: true,
        modules: [{ width: 0.6 }, { width: 0.9 }]
      });
      scene.add(run);
      """
    let glb = try await ThreeCompiler.compile(script)
    XCTAssertEqual(Array(glb.prefix(4)), Self.glbMagic)
    guard let session = XRLiveRuntimeSession(glbData: glb) else {
      XCTFail("Expected XRLiveRuntimeSession to load compiled Phase 4 GLB")
      return
    }
    let panelIdx = session.nodeIndex(named: "GarageMain_panel0")
    XCTAssertNotNil(panelIdx, "Expected GarageMain_panel0 node")
    if let idx = panelIdx {
      session.dispatchSelect(nodeIndex: idx)
      for _ in 0..<5 { session.step(dt: 0.25) }
      XCTAssertEqual(
        session.clampedAnimationProgress(named: "GarageMain_sectionalToggle") ?? -1,
        1.0, accuracy: 1e-3)
    }
  }

  func testToggleTransformPreOpenedClosesOnFirstSelect() async throws {
    ThreeCompiler.setBackend(nil)
    let script = """
      const sOpen = Math.sin((85 * Math.PI) / 360);
      const cOpen = Math.cos((85 * Math.PI) / 360);
      const mat = new THREE.MeshStandardMaterial({ color: 0xcccccc });

      const drawer = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.2, 0.4), mat);
      drawer.name = 'PreOpenDrawer';
      drawer.position.set(0, 0, 0.35);
      drawer.userData.interactivity = {
        onSelect: [{ action: 'toggleTransform', property: 'translation', from: [0, 0, 0], to: [0, 0, 0.4], duration: 0.1 }]
      };

      const door = new THREE.Mesh(new THREE.BoxGeometry(0.9, 2.1, 0.04), mat);
      door.name = 'PreOpenDoor';
      door.quaternion.set(0, -sOpen, 0, -cOpen);
      door.userData.interactivity = {
        onSelect: [{ action: 'toggleTransform', property: 'rotation', from: [0, 0, 0, 1], to: [0, sOpen, 0, cOpen], duration: 0.1 }]
      };

      const box = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 0.3), mat);
      box.name = 'PreExpandedBox';
      box.scale.set(1.9, 1.9, 1.9);
      box.userData.interactivity = {
        onSelect: [{ action: 'toggleTransform', property: 'scale', from: [1, 1, 1], to: [2, 2, 2], duration: 0.1 }]
      };

      scene.add(drawer, door, box);
      """
    let glb = try await ThreeCompiler.compile(script)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    session.start()

    let drawerIdx = try XCTUnwrap(session.nodeIndex(named: "PreOpenDrawer"))
    let doorIdx = try XCTUnwrap(session.nodeIndex(named: "PreOpenDoor"))
    let boxIdx = try XCTUnwrap(session.nodeIndex(named: "PreExpandedBox"))

    // Click 1 closes all 3 back to `from` without callers reversing from/to.
    session.dispatchSelect(nodeIndex: drawerIdx)
    session.dispatchSelect(nodeIndex: doorIdx)
    session.dispatchSelect(nodeIndex: boxIdx)
    for _ in 0..<4 { session.step(dt: 0.05) }

    XCTAssertEqual(try XCTUnwrap(session.nodeTransform(at: drawerIdx)).translation.z, 0.0, accuracy: 1e-3)
    XCTAssertEqual(try XCTUnwrap(session.nodeTransform(at: doorIdx)).rotation.imag.y, 0.0, accuracy: 1e-3)
    XCTAssertEqual(try XCTUnwrap(session.nodeTransform(at: boxIdx)).scale.x, 1.0, accuracy: 1e-3)

    // Click 2 re-opens all 3 back to `to`.
    session.dispatchSelect(nodeIndex: drawerIdx)
    session.dispatchSelect(nodeIndex: doorIdx)
    session.dispatchSelect(nodeIndex: boxIdx)
    for _ in 0..<4 { session.step(dt: 0.05) }

    let expectedSin = Float(sin(85.0 * Double.pi / 360.0))
    XCTAssertEqual(try XCTUnwrap(session.nodeTransform(at: drawerIdx)).translation.z, 0.4, accuracy: 1e-3)
    XCTAssertEqual(abs(try XCTUnwrap(session.nodeTransform(at: doorIdx)).rotation.imag.y), expectedSin, accuracy: 1e-3)
    XCTAssertEqual(try XCTUnwrap(session.nodeTransform(at: boxIdx)).scale.x, 2.0, accuracy: 1e-3)
  }

  func testToggleAnimationStatePersistsAcrossToggleTransformClick() async throws {
    ThreeCompiler.setBackend(nil)
    let script = """
      const panel = new THREE.Mesh(
        new THREE.BoxGeometry(2.0, 0.5, 0.05),
        new THREE.MeshStandardMaterial({ color: 0xd8d5cf })
      );
      panel.name = 'GD1_panel0';
      panel.position.set(0, 0.25, 0);
      panel.userData.interactivity = {
        onSelect: [{ action: 'toggleAnimation', clip: 'GarageOpen', duration: 0.4, easing: 'easeInOut' }]
      };
      const entry = new THREE.Mesh(
        new THREE.BoxGeometry(0.9, 2.1, 0.04),
        new THREE.MeshStandardMaterial({ color: 0x8b6b4a })
      );
      entry.name = 'Entry1_leaf0';
      entry.position.set(3, 1.05, 0);
      entry.userData.interactivity = {
        onSelect: [{
          action: 'toggleTransform', property: 'rotation',
          from: [0, 0, 0, 1], to: [0, Math.SQRT1_2, 0, Math.SQRT1_2], duration: 0.1
        }]
      };
      const clip = new THREE.AnimationClip('GarageOpen', 0.4, [
        new THREE.VectorKeyframeTrack('GD1_panel0.position', [0, 0.4], [0, 0.25, 0, 0, 2.25, -1.2])
      ]);
      scene.animations = [clip];
      scene.add(panel, entry);
      """
    let glb = try await ThreeCompiler.compile(script)
    let session = try XCTUnwrap(XRLiveRuntimeSession(glbData: glb))
    final class TransformRecorder: XRLiveRuntimeSessionDelegate {
      var changedNodes: [Int] = []
      func nodeTransformChanged(_ nodeIndex: Int, transform: XRNodeTransform) {
        changedNodes.append(nodeIndex)
      }
    }
    let recorder = TransformRecorder()
    session.delegate = recorder
    session.start()

    let panelIdx = try XCTUnwrap(session.nodeIndex(named: "GD1_panel0"))
    let entryIdx = try XCTUnwrap(session.nodeIndex(named: "Entry1_leaf0"))

    session.dispatchSelect(nodeIndex: panelIdx)
    for _ in 0..<5 { session.step(dt: 0.1) }
    XCTAssertEqual(session.clampedAnimationProgress(named: "GarageOpen") ?? -1, 1.0, accuracy: 1e-3)
    recorder.changedNodes.removeAll()

    // Clicking a separate toggleTransform door must neither reset clamped animation progress
    // nor emit a spurious nodeTransformChanged callback for the animated garage panel.
    session.dispatchSelect(nodeIndex: entryIdx)
    for _ in 0..<3 { session.step(dt: 0.1) }
    XCTAssertEqual(session.clampedAnimationProgress(named: "GarageOpen") ?? -1, 1.0, accuracy: 1e-3)
    XCTAssertTrue(recorder.changedNodes.contains(entryIdx))
    XCTAssertFalse(recorder.changedNodes.contains(panelIdx))
    XCTAssertGreaterThan(abs(try XCTUnwrap(session.nodeTransform(at: entryIdx)).rotation.imag.y), 0.5)
  }
}
