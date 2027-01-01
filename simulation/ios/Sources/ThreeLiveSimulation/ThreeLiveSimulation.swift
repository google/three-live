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

@_exported import ThreeLiveSimulationC

/// Where a script engine in another library finds the simulation core. **Experimental.**
///
/// Register the table with the engine, and each entry becomes a function in the script
/// (`simulation/core/src/kernels.rs`). The C functions are in `three_live_sim.h`.
public enum ThreeLiveSimulation {
  /// Version of the linked library's functions and buffer layout.
  public static var version: UInt32 { three_live_sim_version() }

  /// Version of the table's format.
  public static var tableVersion: UInt32 { three_live_sim_kernel_abi_version() }

  /// The table of functions and its length.
  public static var table: (base: UnsafeRawPointer, count: Int)? {
    var count = 0
    guard let base = three_live_sim_kernel_table(&count), count > 0 else { return nil }
    return (base, count)
  }

  /// Frees what a function in the table returned.
  public static let free: @convention(c) (UnsafeMutablePointer<UInt8>?, Int) -> Void =
    three_live_sim_kernel_free
}
