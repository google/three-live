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

// Optional Jetpack SceneCore adapter for three-live on Android XR. The core `android-runtime`
// library stays zero-dependency; Android XR apps opt in by adding this module and passing
// ThreeLiveSceneCoreGrab to XRLiveSceneCoreHelper.applyTraitsFromGlb().

plugins {
  id("com.android.library")
  id("org.jetbrains.kotlin.android")
}

base { archivesName.set("three-live-scenecore") }

android {
  namespace = "com.google.threelive.scenecore"
  compileSdk = 36

  defaultConfig { minSdk = 26 }

  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }

  testOptions { unitTests { isIncludeAndroidResources = true } }
}

tasks.withType<org.jetbrains.kotlin.gradle.tasks.KotlinCompile>().configureEach {
  compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) }
}

dependencies {
  api(project(":android-runtime"))
  api("androidx.xr.runtime:runtime:1.0.0")
  api("androidx.xr.scenecore:scenecore:1.0.1")
  implementation("androidx.lifecycle:lifecycle-common:2.8.7")

  testImplementation("androidx.activity:activity:1.10.1")
  testImplementation("androidx.xr.scenecore:scenecore-testing:1.0.1")
  testImplementation("junit:junit:4.13.2")
  testImplementation("org.robolectric:robolectric:4.16")
}
