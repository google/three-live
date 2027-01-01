// swift-tools-version: 5.9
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

// For testing the simulation package on its own. Build its framework first:
//
//   simulation/build.sh ios
//
// Apps use the `ThreeLiveSimulation` product of the package at the top of the repository.

import PackageDescription

let package = Package(
  name: "ThreeLiveSimulation",
  platforms: [.iOS(.v15), .macOS(.v12)],
  products: [.library(name: "ThreeLiveSimulation", targets: ["ThreeLiveSimulation"])],
  targets: [
    .target(
      name: "ThreeLiveSimulationC",
      path: "Sources/ThreeLiveSimulationC",
      publicHeadersPath: "include"
    ),
    .binaryTarget(name: "ThreeLiveSimulationBinary", path: "ThreeLiveSimulation.xcframework"),
    .target(
      name: "ThreeLiveSimulation",
      dependencies: ["ThreeLiveSimulationC", "ThreeLiveSimulationBinary"],
      path: "Sources/ThreeLiveSimulation"
    ),
    .testTarget(
      name: "ThreeLiveSimulationTests",
      dependencies: ["ThreeLiveSimulation"],
      path: "Tests/ThreeLiveSimulationTests"
    ),
  ]
)
