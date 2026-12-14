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

import Dispatch
import Foundation

/// Errors thrown by the ThreeLive compiler.
public enum ThreeCompilerError: Error, LocalizedError, Equatable {
  /// The native or host compiler reported a failure. The payload is the compiler diagnostic.
  case compilationFailed(String)

  /// The supplied script cannot be passed across the C boundary. The payload explains why.
  case invalidScript(String)

  /// The compiler reported success but produced no bytes.
  case emptyResult(String)

  public var errorDescription: String? {
    switch self {
    case .compilationFailed(let message):
      return "Three.js compilation failed: \(message)"
    case .invalidScript(let reason):
      return "Script could not be passed to the native compiler: \(reason)"
    case .emptyResult(let operation):
      return "Native compiler returned an empty buffer from \(operation)"
    }
  }
}

/// A trusted host-supplied JavaScript extension bundle (for example a Layer 4 domain kit
/// such as `three-live-kit-interior.min.js` or a script invoking
/// `ThreeEngine.registerExtension(...)`) evaluated into each compiler JS realm before
/// `ThreeEngine.installSandboxHardening()`.
public struct CompilerExtension: Sendable, Equatable {
  public let name: String
  public let script: String

  public init(name: String, script: String) {
    self.name = name
    self.script = script
  }
}

/// Trusted local compiler resource-limit profile for `ThreeCompiler.compileTrusted(...)`.
///
/// Existing `ThreeCompiler.compile(...)` / `compileUSDZ(...)` entry points remain hard-pinned
/// to `.strict` so untrusted scripts cannot raise their own quotas.
public enum ThreeCompilerLimitsProfile: UInt8, Sendable, Equatable {
  case strict = 0
  case web = 1
  case studio = 2
}

/// Pluggable compiler backend SPI for `ThreeCompiler`.
///
/// Host applications that already embed a JavaScript engine (such as Boa, JavaScriptCore, or
/// QuickJS) can depend on `ThreeLiveRuntime` + `ThreeLiveKernels` (without linking a second Boa
/// JavaScript engine) and register a custom `ThreeCompilerBackend` via
/// `ThreeCompiler.setBackend(_:)` backed by `three-live-compiler-bundle.min.js`.
///
/// Standalone applications that depend on `ThreeLiveCompiler` automatically use
/// `NativeThreeCompilerBackend` with zero configuration.
public protocol ThreeCompilerBackend: Sendable {
  /// Synchronously compiles a Three.js scene script into binary GLB `Data`.
  func compileToGLBSync(_ script: String) throws -> Data

  /// Synchronously compiles a trusted local Three.js scene script into binary GLB `Data`
  /// using the specified `ThreeCompilerLimitsProfile`.
  func compileTrustedToGLBSync(_ script: String, limits: ThreeCompilerLimitsProfile) throws -> Data

  /// Asynchronously compiles a Three.js scene script into binary GLB `Data`.
  func compileToGLB(_ script: String) async throws -> Data

  /// Asynchronously compiles a trusted local Three.js scene script into binary GLB `Data`
  /// using the specified `ThreeCompilerLimitsProfile`.
  func compileTrustedToGLB(_ script: String, limits: ThreeCompilerLimitsProfile) async throws -> Data

  /// Synchronously compiles a Three.js scene script into 64-byte aligned binary USDZ `Data`.
  func compileToUSDZSync(_ script: String) throws -> Data

  /// Synchronously compiles a trusted local Three.js scene script into binary USDZ `Data`
  /// using the specified `ThreeCompilerLimitsProfile`.
  func compileTrustedToUSDZSync(_ script: String, limits: ThreeCompilerLimitsProfile) throws -> Data

  /// Asynchronously compiles a trusted local Three.js scene script into binary USDZ `Data`
  /// using the specified `ThreeCompilerLimitsProfile`.
  func compileTrustedToUSDZ(_ script: String, limits: ThreeCompilerLimitsProfile) async throws -> Data

  /// Synchronously compiles a Three.js scene script into 64-byte aligned binary USDZ `Data`,
  /// optionally auto-baking static vertex AO into `primvars:displayColor`.
  func compileToUSDZSync(
    _ script: String,
    ambientOcclusion: XRAmbientOcclusionOptions
  ) throws -> Data

  /// Asynchronously compiles a Three.js scene script into 64-byte aligned binary USDZ `Data`.
  func compileToUSDZ(_ script: String) async throws -> Data

  /// Asynchronously compiles a Three.js scene script into 64-byte aligned binary USDZ `Data`,
  /// optionally auto-baking static vertex AO into `primvars:displayColor`.
  func compileToUSDZ(
    _ script: String,
    ambientOcclusion: XRAmbientOcclusionOptions
  ) async throws -> Data

  /// Synchronously transcodes binary GLB `Data` into 64-byte aligned binary USDZ `Data`.
  func glbToUSDZSync(_ glbData: Data) throws -> Data

  /// Synchronously transcodes binary GLB `Data` into 64-byte aligned binary USDZ `Data`,
  /// optionally auto-baking static vertex AO into `primvars:displayColor`.
  func glbToUSDZSync(
    _ glbData: Data,
    ambientOcclusion: XRAmbientOcclusionOptions
  ) throws -> Data

  /// Asynchronously transcodes binary GLB `Data` into 64-byte aligned binary USDZ `Data`.
  func glbToUSDZ(_ glbData: Data) async throws -> Data

  /// Asynchronously transcodes binary GLB `Data` into 64-byte aligned binary USDZ `Data`,
  /// optionally auto-baking static vertex AO into `primvars:displayColor`.
  func glbToUSDZ(
    _ glbData: Data,
    ambientOcclusion: XRAmbientOcclusionOptions
  ) async throws -> Data

  /// Executes one AI scene-editing / selection / texture / voice JSON protocol request.
  ///
  /// Always returns a JSON string (`{"error": ...}` on invalid input).
  func aiCall(_ request: String, onCompilerThread: Bool) async throws -> String

  /// Registers (or replaces by name) a trusted compiler extension script evaluated before
  /// sandbox hardening. Host JS backends may also inspect `ThreeCompiler.registeredExtensions`
  /// when initializing their JS realm.
  func registerExtension(_ ext: CompilerExtension) throws

  /// Unregisters a custom compiler extension by name. Returns `true` if removed.
  func unregisterExtension(named name: String) -> Bool

  /// Removes all registered custom compiler extensions without changing default-kits enablement.
  func clearExtensions()

  /// Controls whether the embedded Layer 4 standard domain kits bundle is loaded automatically.
  func setDefaultKitsEnabled(_ enabled: Bool)
}

extension ThreeCompilerBackend {
  public func registerExtension(_ ext: CompilerExtension) throws {}
  public func unregisterExtension(named name: String) -> Bool { false }
  public func clearExtensions() {}
  public func setDefaultKitsEnabled(_ enabled: Bool) {}

  public func compileToGLB(_ script: String) async throws -> Data {
    try await ThreeCompiler.offloadToCompilerThread {
      try compileToGLBSync(script)
    }
  }

  public func compileTrustedToGLBSync(
    _ script: String,
    limits: ThreeCompilerLimitsProfile
  ) throws -> Data {
    if limits == .strict {
      return try compileToGLBSync(script)
    }
    throw ThreeCompilerError.compilationFailed(
      "Active ThreeCompilerBackend does not support trusted limits profile '\(limits)'"
    )
  }

  public func compileTrustedToGLB(
    _ script: String,
    limits: ThreeCompilerLimitsProfile
  ) async throws -> Data {
    try await ThreeCompiler.offloadToCompilerThread {
      try compileTrustedToGLBSync(script, limits: limits)
    }
  }

  public func compileTrustedToUSDZSync(
    _ script: String,
    limits: ThreeCompilerLimitsProfile
  ) throws -> Data {
    if limits == .strict {
      return try compileToUSDZSync(script)
    }
    throw ThreeCompilerError.compilationFailed(
      "Active ThreeCompilerBackend does not support trusted limits profile '\(limits)'"
    )
  }

  public func compileTrustedToUSDZ(
    _ script: String,
    limits: ThreeCompilerLimitsProfile
  ) async throws -> Data {
    try await ThreeCompiler.offloadToCompilerThread {
      try compileTrustedToUSDZSync(script, limits: limits)
    }
  }

  public func compileToUSDZSync(
    _ script: String,
    ambientOcclusion: XRAmbientOcclusionOptions
  ) throws -> Data {
    try compileToUSDZSync(script)
  }

  public func compileToUSDZ(_ script: String) async throws -> Data {
    try await ThreeCompiler.offloadToCompilerThread {
      try compileToUSDZSync(script)
    }
  }

  public func compileToUSDZ(
    _ script: String,
    ambientOcclusion: XRAmbientOcclusionOptions
  ) async throws -> Data {
    try await ThreeCompiler.offloadToCompilerThread {
      try compileToUSDZSync(script, ambientOcclusion: ambientOcclusion)
    }
  }

  public func glbToUSDZSync(
    _ glbData: Data,
    ambientOcclusion: XRAmbientOcclusionOptions
  ) throws -> Data {
    try glbToUSDZSync(glbData)
  }

  public func glbToUSDZ(_ glbData: Data) async throws -> Data {
    try await ThreeCompiler.offloadToCompilerThread {
      try glbToUSDZSync(glbData)
    }
  }

  public func glbToUSDZ(
    _ glbData: Data,
    ambientOcclusion: XRAmbientOcclusionOptions
  ) async throws -> Data {
    try await ThreeCompiler.offloadToCompilerThread {
      try glbToUSDZSync(glbData, ambientOcclusion: ambientOcclusion)
    }
  }
}

/// Objective-C runtime discovery hook implemented by `ThreeLiveCompilerNative` so linking
/// `ThreeLiveCompiler` registers `NativeThreeCompilerBackend` automatically without forcing
/// `ThreeLiveRuntime` to depend on `ThreeLiveCompilerC`.
@objc(ThreeLiveDefaultBackendProvider)
public protocol ThreeLiveDefaultBackendProvider {
  static func createDefaultThreeCompilerBackend() -> Any
}

/// High-performance procedural Three.js to binary glTF 2.0 (GLB) and USDZ compiler
/// for iOS, visionOS, tvOS, and macOS.
public enum ThreeCompiler {

  /// Dedicated OS thread with an 8 MiB stack used to run blocking JS / native compilation.
  ///
  /// Blocking compilation must NOT run on Swift Concurrency's cooperative thread pool, which is
  /// width-limited to roughly the core count. In addition, Darwin's `DispatchQueue` and Swift
  /// Concurrency worker threads allocate only a 512 KiB stack, whereas JS parsers/evaluators (such
  /// as Boa) expect multi-megabyte stack headroom and thread-local engine reuse.
  private final class CompilerWorkerThread: @unchecked Sendable {
    static let shared = CompilerWorkerThread()

    private let condition = NSCondition()
    private var queue: [@Sendable () -> Void] = []
    private var workerThread: Thread?

    private init() {
      let thread = Thread { [weak self] in
        self?.runLoop()
      }
      thread.name = "com.google.threelive.compile"
      thread.qualityOfService = .userInitiated
      thread.stackSize = 8 * 1024 * 1024
      self.workerThread = thread
      thread.start()
    }

    var isCurrentThread: Bool {
      Thread.current === workerThread
    }

    func enqueue(_ job: @escaping @Sendable () -> Void) {
      condition.lock()
      queue.append(job)
      condition.signal()
      condition.unlock()
    }

    func performSync<T: Sendable>(_ work: @escaping @Sendable () throws -> T) throws -> T {
      if isCurrentThread {
        return try work()
      }
      let box = SyncResultBox<T>()
      enqueue {
        box.complete(with: Result(catching: work))
      }
      return try box.wait()
    }

    private func runLoop() {
      while true {
        let job: @Sendable () -> Void
        condition.lock()
        while queue.isEmpty {
          condition.wait()
        }
        job = queue.removeFirst()
        condition.unlock()
        autoreleasepool {
          job()
        }
      }
    }
  }

  private final class SyncResultBox<T>: @unchecked Sendable {
    private let condition = NSCondition()
    private var result: Result<T, Error>?

    func complete(with value: Result<T, Error>) {
      condition.lock()
      result = value
      condition.signal()
      condition.unlock()
    }

    func wait() throws -> T {
      condition.lock()
      while result == nil {
        condition.wait()
      }
      let r = result!
      condition.unlock()
      return try r.get()
    }
  }

  private final class BackendRegistry: @unchecked Sendable {
    static let shared = BackendRegistry()

    private let lock = NSLock()
    private var customBackend: (any ThreeCompilerBackend)?
    private var defaultDiscoveryEnabled = true
    private var defaultResolved = false
    private var discoveredDefaultBackend: (any ThreeCompilerBackend)?

    func setCustom(_ backend: (any ThreeCompilerBackend)?) {
      lock.lock()
      customBackend = backend
      lock.unlock()
    }

    func setDefaultDiscoveryEnabled(_ enabled: Bool) {
      lock.lock()
      defaultDiscoveryEnabled = enabled
      lock.unlock()
    }

    func current() -> (any ThreeCompilerBackend)? {
      lock.lock()
      defer { lock.unlock() }
      if let customBackend {
        return customBackend
      }
      guard defaultDiscoveryEnabled else {
        return nil
      }
      if !defaultResolved {
        discoveredDefaultBackend = Self.discoverDefaultBackend()
        defaultResolved = true
      }
      return discoveredDefaultBackend
    }

    private static func discoverDefaultBackend() -> (any ThreeCompilerBackend)? {
      guard
        let cls = NSClassFromString("ThreeLiveNativeCompilerBackendRegistrar")
          as? ThreeLiveDefaultBackendProvider.Type
      else {
        return nil
      }
      return cls.createDefaultThreeCompilerBackend() as? any ThreeCompilerBackend
    }
  }

  /// Maximum Unicode scalar length of a registered compiler extension name.
  public static let maxExtensionNameLength = 128
  /// Maximum UTF-8 byte length of a single registered compiler extension JS bundle.
  public static let maxExtensionBytes = 16 * 1024 * 1024
  /// Maximum cumulative UTF-8 byte length across all custom registered compiler extensions.
  public static let maxTotalExtensionBytes = 32 * 1024 * 1024
  /// Maximum number of distinct custom compiler extensions registered concurrently.
  public static let maxExtensions = 64

  private final class ExtensionRegistry: @unchecked Sendable {
    static let shared = ExtensionRegistry()

    // Lock order: `syncLock` (outer, serializes backend calls & `setBackend`) ->
    // `stateLock` (inner, leaf-only, NEVER held across `backend.*` callbacks so
    // host backends may safely read `ThreeCompiler.registeredExtensions` reentrantly).
    private let syncLock = NSLock()
    private let stateLock = NSLock()
    private var extensions: [CompilerExtension] = []
    private var defaultKitsEnabledValue = true
    private var hasMutated = false

    func validate(name: String, script: String) throws -> CompilerExtension {
      guard !name.utf8.contains(0) else {
        throw ThreeCompilerError.invalidScript(
          "Compiler extension name must not contain embedded NUL bytes"
        )
      }
      let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !trimmed.isEmpty, trimmed.unicodeScalars.count <= ThreeCompiler.maxExtensionNameLength
      else {
        throw ThreeCompilerError.invalidScript(
          "Compiler extension name must be 1..\(ThreeCompiler.maxExtensionNameLength) characters"
        )
      }
      guard !script.utf8.contains(0) else {
        throw ThreeCompilerError.invalidScript(
          "Compiler extension '\(trimmed)' script must not contain embedded NUL bytes"
        )
      }
      guard !script.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
        throw ThreeCompilerError.invalidScript(
          "Compiler extension '\(trimmed)' script must not be empty"
        )
      }
      let scriptBytes = script.utf8.count
      guard scriptBytes <= ThreeCompiler.maxExtensionBytes else {
        throw ThreeCompilerError.invalidScript(
          "Compiler extension '\(trimmed)' script (\(scriptBytes) bytes) exceeds max \(ThreeCompiler.maxExtensionBytes) bytes"
        )
      }
      return CompilerExtension(name: trimmed, script: script)
    }

    func register(name: String, script: String) throws {
      let entry = try validate(name: name, script: script)
      syncLock.lock()
      defer { syncLock.unlock() }

      let previous: ([CompilerExtension], Bool)
      stateLock.lock()
      do {
        let existingIdx = extensions.firstIndex(where: { $0.name == entry.name })
        if existingIdx == nil, extensions.count >= ThreeCompiler.maxExtensions {
          stateLock.unlock()
          throw ThreeCompilerError.invalidScript(
            "Cannot register compiler extension '\(entry.name)': limit of \(ThreeCompiler.maxExtensions) extensions reached"
          )
        }
        let currentTotal = extensions.reduce(0) { $0 + $1.script.utf8.count }
        let replacedBytes = existingIdx.map { extensions[$0].script.utf8.count } ?? 0
        let newTotal = (currentTotal - replacedBytes) + entry.script.utf8.count
        guard newTotal <= ThreeCompiler.maxTotalExtensionBytes else {
          stateLock.unlock()
          throw ThreeCompilerError.invalidScript(
            "Cannot register compiler extension '\(entry.name)': total extension bytes (\(newTotal)) exceeds max \(ThreeCompiler.maxTotalExtensionBytes)"
          )
        }
        previous = (extensions, hasMutated)
        if let idx = existingIdx {
          extensions[idx] = entry
        } else {
          extensions.append(entry)
        }
        hasMutated = true
        stateLock.unlock()
      }

      if let backend = BackendRegistry.shared.current() {
        do {
          try backend.registerExtension(entry)
        } catch {
          stateLock.lock()
          extensions = previous.0
          hasMutated = previous.1
          stateLock.unlock()
          throw error
        }
      }
    }

    func unregister(named name: String) -> Bool {
      let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !trimmed.isEmpty else { return false }
      syncLock.lock()
      defer { syncLock.unlock() }
      stateLock.lock()
      let before = extensions.count
      extensions.removeAll(where: { $0.name == trimmed })
      let removedLocal = extensions.count != before
      if removedLocal { hasMutated = true }
      stateLock.unlock()
      let removedBackend = BackendRegistry.shared.current()?.unregisterExtension(named: trimmed) ?? false
      if removedBackend {
        stateLock.lock()
        hasMutated = true
        stateLock.unlock()
      }
      return removedLocal || removedBackend
    }

    func clear() {
      syncLock.lock()
      defer { syncLock.unlock() }
      stateLock.lock()
      if !extensions.isEmpty { hasMutated = true }
      extensions.removeAll()
      stateLock.unlock()
      BackendRegistry.shared.current()?.clearExtensions()
    }

    func setDefaultKitsEnabled(_ enabled: Bool) {
      syncLock.lock()
      defer { syncLock.unlock() }
      stateLock.lock()
      if defaultKitsEnabledValue != enabled { hasMutated = true }
      defaultKitsEnabledValue = enabled
      stateLock.unlock()
      BackendRegistry.shared.current()?.setDefaultKitsEnabled(enabled)
    }

    func swapBackend(_ backend: (any ThreeCompilerBackend)?) {
      syncLock.lock()
      defer { syncLock.unlock() }
      BackendRegistry.shared.setCustom(backend)
      syncIfMutated(explicitTarget: backend)
    }

    func setDefaultDiscoveryEnabled(_ enabled: Bool) {
      syncLock.lock()
      defer { syncLock.unlock() }
      BackendRegistry.shared.setDefaultDiscoveryEnabled(enabled)
      if enabled {
        syncIfMutated(explicitTarget: nil)
      }
    }

    private func syncIfMutated(explicitTarget: (any ThreeCompilerBackend)?) {
      let state = snapshotWithFlag()
      guard state.hasMutated, let target = explicitTarget ?? BackendRegistry.shared.current() else {
        return
      }
      target.clearExtensions()
      target.setDefaultKitsEnabled(state.defaultKitsEnabled)
      for ext in state.extensions {
        do {
          try target.registerExtension(ext)
        } catch {
          print("ThreeCompiler: failed to replay extension '\(ext.name)' onto backend: \(error)")
        }
      }
    }

    private func snapshotWithFlag() -> (
      extensions: [CompilerExtension], defaultKitsEnabled: Bool, hasMutated: Bool
    ) {
      stateLock.lock()
      defer { stateLock.unlock() }
      return (extensions, defaultKitsEnabledValue, hasMutated)
    }

    func snapshot() -> (extensions: [CompilerExtension], defaultKitsEnabled: Bool) {
      stateLock.lock()
      defer { stateLock.unlock() }
      return (extensions, defaultKitsEnabledValue)
    }
  }

  // MARK: - Backend management & worker thread utilities

  /// Installs a custom `ThreeCompilerBackend` (or `nil` to restore the default
  /// `NativeThreeCompilerBackend` when `ThreeLiveCompiler` is linked).
  public static func setBackend(_ backend: (any ThreeCompilerBackend)?) {
    ExtensionRegistry.shared.swapBackend(backend)
  }

  // MARK: - Pluggable compiler extensions (Layer 4 domain kits)

  /// Registers (or replaces by `name`) a trusted JavaScript extension / domain kit evaluated
  /// into subsequent compiler JS realms before `ThreeEngine.installSandboxHardening()`.
  public static func registerExtension(name: String, script: String) throws {
    try ExtensionRegistry.shared.register(name: name, script: script)
  }

  /// Removes a previously registered custom compiler extension by `name`.
  @discardableResult
  public static func unregisterExtension(named name: String) -> Bool {
    ExtensionRegistry.shared.unregister(named: name)
  }

  /// Removes all registered custom compiler extensions without modifying `defaultKitsEnabled`.
  public static func clearExtensions() {
    ExtensionRegistry.shared.clear()
  }

  /// Snapshot of all registered custom compiler extensions in load order.
  public static var registeredExtensions: [CompilerExtension] {
    ExtensionRegistry.shared.snapshot().extensions
  }

  /// Whether the embedded Layer 4 standard domain kits bundle is loaded automatically.
  public static var defaultKitsEnabled: Bool {
    ExtensionRegistry.shared.snapshot().defaultKitsEnabled
  }

  /// Enables or disables automatic loading of the embedded Layer 4 standard domain kits bundle.
  public static func setDefaultKitsEnabled(_ enabled: Bool) {
    ExtensionRegistry.shared.setDefaultKitsEnabled(enabled)
  }

  /// Enables or disables Objective-C auto-discovery of `NativeThreeCompilerBackend` in tests
  /// (for example under `swift test`, which links all package `.testTarget`s into a single
  /// `.xctest` bundle even when an individual test target only depends on `ThreeLiveRuntime`).
  @_spi(Testing)
  public static func setDefaultBackendDiscoveryEnabled(_ enabled: Bool) {
    ExtensionRegistry.shared.setDefaultDiscoveryEnabled(enabled)
  }

  /// The currently active `ThreeCompilerBackend`, or `nil` when `ThreeLiveRuntime` is linked
  /// standalone and no custom backend has been installed via `setBackend(_:)`.
  public static var backend: (any ThreeCompilerBackend)? {
    BackendRegistry.shared.current()
  }

  /// Runs blocking compilation work synchronously on the dedicated 8 MiB stack compiler thread.
  public static func performOnCompilerThread<T: Sendable>(
    _ work: @escaping @Sendable () throws -> T
  ) throws -> T {
    try CompilerWorkerThread.shared.performSync(work)
  }

  /// Runs blocking compilation work asynchronously on the dedicated 8 MiB stack compiler thread
  /// without occupying Swift Concurrency's cooperative thread pool.
  public static func offloadToCompilerThread<T: Sendable>(
    _ work: @escaping @Sendable () throws -> T
  ) async throws -> T {
    try await withCheckedThrowingContinuation { continuation in
      CompilerWorkerThread.shared.enqueue {
        continuation.resume(with: Result(catching: work))
      }
    }
  }

  /// Converts a Swift `String` into a NUL-terminated UTF-8 buffer suitable for C ABIs, rejecting
  /// embedded U+0000 scalars rather than silently truncating at the first NUL byte.
  public static func validateNullFreeUTF8(_ script: String) throws -> [CChar] {
    var bytes = Array(script.utf8)
    if let nullIndex = bytes.firstIndex(of: 0) {
      throw ThreeCompilerError.invalidScript(
        "script contains an embedded NUL byte at offset \(nullIndex), "
          + "which cannot be represented as a C string"
      )
    }
    bytes.append(0)
    return bytes.map { CChar(bitPattern: $0) }
  }

  private static func requireBackend() throws -> any ThreeCompilerBackend {
    if let resolved = BackendRegistry.shared.current() {
      return resolved
    }
    throw ThreeCompilerError.compilationFailed(
      "No ThreeCompilerBackend is installed and ThreeLiveCompilerNative is not linked. "
        + "Either link the 'ThreeLiveCompiler' product for the built-in Rust+Boa backend, "
        + "or register your host JS engine via ThreeCompiler.setBackend(...)."
    )
  }

  // MARK: - Asynchronous entry points

  /// Compiles a Three.js scene script into binary GLB `Data`.
  public static func compile(
    _ script: String,
    capabilities: ThreeLiveCapabilities? = nil,
    onCapabilityDenied: (@Sendable (CapabilityDeniedEvent) -> Void)? = nil
  ) async throws -> Data {
    try requireScriptsCapability(capabilities, onCapabilityDenied: onCapabilityDenied)
    _ = try validateNullFreeUTF8(script)
    return try await requireBackend().compileToGLB(script)
  }

  /// Compiles a trusted local Three.js scene script into binary GLB `Data` with an explicit
  /// `ThreeCompilerLimitsProfile` (`.strict`, `.web`, or `.studio`).
  ///
  /// Only call this for trusted first-party or local scripts; untrusted content must use
  /// `compile(_:)` which stays hard-pinned to `.strict`.
  public static func compileTrusted(
    _ script: String,
    limits: ThreeCompilerLimitsProfile = .strict,
    capabilities: ThreeLiveCapabilities? = nil,
    onCapabilityDenied: (@Sendable (CapabilityDeniedEvent) -> Void)? = nil
  ) async throws -> Data {
    try requireScriptsCapability(capabilities, onCapabilityDenied: onCapabilityDenied)
    _ = try validateNullFreeUTF8(script)
    return try await requireBackend().compileTrustedToGLB(script, limits: limits)
  }

  /// Compiles a trusted local Three.js scene script into binary USDZ `Data` with an explicit
  /// `ThreeCompilerLimitsProfile`.
  public static func compileUSDZTrusted(
    _ script: String,
    limits: ThreeCompilerLimitsProfile = .strict,
    capabilities: ThreeLiveCapabilities? = nil,
    onCapabilityDenied: (@Sendable (CapabilityDeniedEvent) -> Void)? = nil
  ) async throws -> Data {
    try requireScriptsCapability(capabilities, onCapabilityDenied: onCapabilityDenied)
    _ = try validateNullFreeUTF8(script)
    return try await requireBackend().compileTrustedToUSDZ(script, limits: limits)
  }

  /// Convenience alias for `compile(_:)` matching `compileUSDZ(_:)`.
  public static func compileGLB(
    _ script: String,
    capabilities: ThreeLiveCapabilities? = nil,
    onCapabilityDenied: (@Sendable (CapabilityDeniedEvent) -> Void)? = nil
  ) async throws -> Data {
    try await compile(script, capabilities: capabilities, onCapabilityDenied: onCapabilityDenied)
  }

  /// Compiles a Three.js scene script into 64-byte aligned binary USDZ `Data`.
  public static func compileUSDZ(
    _ script: String,
    capabilities: ThreeLiveCapabilities? = nil,
    onCapabilityDenied: (@Sendable (CapabilityDeniedEvent) -> Void)? = nil,
    ambientOcclusion: XRAmbientOcclusionOptions = .off
  ) async throws -> Data {
    try requireScriptsCapability(capabilities, onCapabilityDenied: onCapabilityDenied)
    _ = try validateNullFreeUTF8(script)
    if ambientOcclusion.mode.shouldBakeForUSDZ {
      return try await requireBackend().compileToUSDZ(script, ambientOcclusion: ambientOcclusion)
    }
    return try await requireBackend().compileToUSDZ(script)
  }

  /// Transcodes binary GLB `Data` directly into 64-byte aligned binary USDZ `Data`.
  public static func glbToUSDZ(
    _ glbData: Data,
    ambientOcclusion: XRAmbientOcclusionOptions = .off
  ) async throws -> Data {
    guard !glbData.isEmpty else {
      throw ThreeCompilerError.compilationFailed("Null or empty GLB data provided")
    }
    if ambientOcclusion.mode.shouldBakeForUSDZ {
      return try await requireBackend().glbToUSDZ(glbData, ambientOcclusion: ambientOcclusion)
    }
    return try await requireBackend().glbToUSDZ(glbData)
  }

  // MARK: - Synchronous entry points

  /// Synchronous compilation entry point. Safe to call from background threads.
  public static func compileSync(
    _ script: String,
    capabilities: ThreeLiveCapabilities? = nil,
    onCapabilityDenied: ((CapabilityDeniedEvent) -> Void)? = nil
  ) throws -> Data {
    try requireScriptsCapability(capabilities, onCapabilityDenied: onCapabilityDenied)
    _ = try validateNullFreeUTF8(script)
    return try requireBackend().compileToGLBSync(script)
  }

  /// Synchronous trusted-local GLB compilation entry point with an explicit `ThreeCompilerLimitsProfile`.
  public static func compileTrustedSync(
    _ script: String,
    limits: ThreeCompilerLimitsProfile = .strict,
    capabilities: ThreeLiveCapabilities? = nil,
    onCapabilityDenied: ((CapabilityDeniedEvent) -> Void)? = nil
  ) throws -> Data {
    try requireScriptsCapability(capabilities, onCapabilityDenied: onCapabilityDenied)
    _ = try validateNullFreeUTF8(script)
    return try requireBackend().compileTrustedToGLBSync(script, limits: limits)
  }

  /// Synchronous trusted-local USDZ compilation entry point with an explicit `ThreeCompilerLimitsProfile`.
  public static func compileUSDZTrustedSync(
    _ script: String,
    limits: ThreeCompilerLimitsProfile = .strict,
    capabilities: ThreeLiveCapabilities? = nil,
    onCapabilityDenied: ((CapabilityDeniedEvent) -> Void)? = nil
  ) throws -> Data {
    try requireScriptsCapability(capabilities, onCapabilityDenied: onCapabilityDenied)
    _ = try validateNullFreeUTF8(script)
    return try requireBackend().compileTrustedToUSDZSync(script, limits: limits)
  }

  /// Convenience alias for `compileSync(_:)` matching `compileUSDZSync(_:)`.
  public static func compileGLBSync(
    _ script: String,
    capabilities: ThreeLiveCapabilities? = nil,
    onCapabilityDenied: ((CapabilityDeniedEvent) -> Void)? = nil
  ) throws -> Data {
    try compileSync(script, capabilities: capabilities, onCapabilityDenied: onCapabilityDenied)
  }

  /// Synchronous USDZ compilation entry point. Safe to call from background threads.
  public static func compileUSDZSync(
    _ script: String,
    capabilities: ThreeLiveCapabilities? = nil,
    onCapabilityDenied: ((CapabilityDeniedEvent) -> Void)? = nil,
    ambientOcclusion: XRAmbientOcclusionOptions = .off
  ) throws -> Data {
    try requireScriptsCapability(capabilities, onCapabilityDenied: onCapabilityDenied)
    _ = try validateNullFreeUTF8(script)
    if ambientOcclusion.mode.shouldBakeForUSDZ {
      return try requireBackend().compileToUSDZSync(script, ambientOcclusion: ambientOcclusion)
    }
    return try requireBackend().compileToUSDZSync(script)
  }

  /// Synchronous GLB to USDZ transcoding entry point. Safe to call from background threads.
  public static func glbToUSDZSync(
    _ glbData: Data,
    ambientOcclusion: XRAmbientOcclusionOptions = .off
  ) throws -> Data {
    guard !glbData.isEmpty else {
      throw ThreeCompilerError.compilationFailed("Null or empty GLB data provided")
    }
    if ambientOcclusion.mode.shouldBakeForUSDZ {
      return try requireBackend().glbToUSDZSync(glbData, ambientOcclusion: ambientOcclusion)
    }
    return try requireBackend().glbToUSDZSync(glbData)
  }

  private static func requireScriptsCapability(
    _ capabilities: ThreeLiveCapabilities?,
    onCapabilityDenied: ((CapabilityDeniedEvent) -> Void)?
  ) throws {
    let policy = capabilities ?? ThreeLiveCapabilities.defaultPolicy
    guard policy.check(.scripts, feature: "compile", onDenied: onCapabilityDenied) else {
      throw ThreeCompilerError.compilationFailed(
        "Capability 'scripts' is disabled in ThreeLiveCapabilities.")
    }
  }

  // MARK: - AI core

  /// Runs one AI scene-editing / voice-protocol JSON request in the active `ThreeCompilerBackend`.
  /// Always returns JSON; failures come back as `{"error": ...}`.
  public static func aiCall(_ request: String, onCompilerThread: Bool) async throws -> String {
    _ = try validateNullFreeUTF8(request)
    return try await requireBackend().aiCall(request, onCompilerThread: onCompilerThread)
  }
}
