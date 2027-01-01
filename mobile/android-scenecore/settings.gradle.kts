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

// Standalone Gradle build. Jetpack SceneCore 1.0.1 needs compileSdk 36 and AGP 8.9.1 or newer, which
// the root build does not use yet. Run it with `gradle -p mobile/android-scenecore`.

pluginManagement {
  repositories {
    google {
      content {
        includeGroupByRegex("com\\.android.*")
        includeGroupByRegex("com\\.google.*")
        includeGroupByRegex("androidx.*")
      }
    }
    mavenCentral()
    gradlePluginPortal()
  }
  plugins {
    id("com.android.library") version "8.13.0"
    id("org.jetbrains.kotlin.android") version "2.1.20"
  }
}

dependencyResolutionManagement {
  repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
  repositories {
    google()
    mavenCentral()
  }
}

rootProject.name = "three-live-scenecore"

include(":android-runtime", ":mobile:android-kernels")

project(":android-runtime").projectDir = file("../android-runtime")

// `:android-runtime` refers to this library by its path in the root build.
project(":mobile").projectDir = file("..")

project(":mobile:android-kernels").projectDir = file("../android-kernels")

// Keep this build's outputs apart from the root build's, which compiles the same sources.
gradle.beforeProject {
  if (path == ":android-runtime" || path == ":mobile:android-kernels") {
    layout.buildDirectory.set(rootDir.resolve("build/$name"))
  }
}
