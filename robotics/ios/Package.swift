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

// Optional robotics package for iOS, visionOS, and macOS.
// Build its XCFramework first:
//
//   robotics/build.sh ios
//
// Separate from Three-Live's root Package.swift so apps that don't use robotics never download it.

import Foundation
import PackageDescription

let repoRoot = URL(fileURLWithPath: #filePath)
  .deletingLastPathComponent()
  .deletingLastPathComponent()
  .deletingLastPathComponent()
let rootPackageId = repoRoot.lastPathComponent.lowercased()

let package = Package(
  name: "ThreeLiveRobotics",
  platforms: [.iOS(.v15), .macOS(.v12), .visionOS(.v1)],
  products: [.library(name: "ThreeLiveRobotics", targets: ["ThreeLiveRobotics"])],
  dependencies: [
    .package(path: "../..")
  ],
  targets: [
    .target(
      name: "ThreeLiveRoboticsC",
      path: "Sources/ThreeLiveRoboticsC",
      publicHeadersPath: "include"
    ),
    .binaryTarget(name: "ThreeLiveRoboticsBinary", path: "ThreeLiveRobotics.xcframework"),
    .target(
      name: "ThreeLiveRobotics",
      dependencies: [
        "ThreeLiveRoboticsC",
        "ThreeLiveRoboticsBinary",
        .product(name: "ThreeLiveRuntime", package: rootPackageId),
      ],
      path: "Sources/ThreeLiveRobotics"
    ),
    .testTarget(
      name: "ThreeLiveRoboticsTests",
      dependencies: [
        "ThreeLiveRobotics",
        .product(name: "ThreeLiveRuntime", package: rootPackageId),
      ],
      path: "Tests/ThreeLiveRoboticsTests"
    ),
  ]
)
