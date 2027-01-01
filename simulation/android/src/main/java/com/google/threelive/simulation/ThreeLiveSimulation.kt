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

package com.google.threelive.simulation

/**
 * Where a script engine in another library finds the simulation core. **Experimental.**
 *
 * Load the library with `System.loadLibrary(ThreeLiveSimulation.LIBRARY)`, then register the table
 * named here with the engine. Each entry becomes a function in the script
 * (`simulation/core/src/kernels.rs`).
 */
object ThreeLiveSimulation {
  /** For `System.loadLibrary`. */
  const val LIBRARY: String = "three_live_sim"

  /** For `dlopen`. */
  const val FILE: String = "libthree_live_sim.so"

  /** Returns the table of functions and writes its length. */
  const val TABLE_SYMBOL: String = "three_live_sim_kernel_table"

  /** Returns the version of the table's format. */
  const val ABI_SYMBOL: String = "three_live_sim_kernel_abi_version"

  /** Frees what a function returned. */
  const val FREE_SYMBOL: String = "three_live_sim_kernel_free"
}
