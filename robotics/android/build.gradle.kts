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

// Optional robotics package for Android (`libthree_live_robotics.so`, JNI wrapper,
// `ThreeLiveRoboticsController`, and optional Jetpack Compose `RobotJointControls`).
// Built by `robotics/build.sh android` (or `robotics/build.sh host` for JVM unit tests).
// Base `:mobile:android-runtime` never depends on this module.

plugins {
  id("com.android.library")
  id("org.jetbrains.kotlin.android")
}

base { archivesName.set("three-live-robotics") }

android {
  namespace = "com.google.threelive.robotics"
  compileSdk = 34

  defaultConfig {
    minSdk = 26
    ndk { abiFilters.addAll(listOf("arm64-v8a", "x86_64", "armeabi-v7a")) }
    consumerProguardFiles("consumer-rules.pro")
  }

  buildTypes {
    release {
      isMinifyEnabled = false
      proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
    }
  }

  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }

  buildFeatures { compose = true }
  composeOptions { kotlinCompilerExtensionVersion = "1.5.8" }

  sourceSets { getByName("main") { jniLibs.srcDirs("src/main/jniLibs") } }

  // JVM unit tests load the host cdylib built by `robotics/build.sh host`.
  testOptions.unitTests.all {
    val hostLibDir = file("../dist/host")
    it.systemProperty("java.library.path", hostLibDir.path)
    it.systemProperty("three.live.robotics.testdata", file("../testdata").path)
    it.inputs.files(hostLibDir)
  }
}

tasks.withType<org.jetbrains.kotlin.gradle.tasks.KotlinCompile>().configureEach {
  compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) }
}

dependencies {
  api(project(":mobile:android-runtime"))

  implementation(platform("androidx.compose:compose-bom:2024.02.00"))
  implementation("androidx.compose.foundation:foundation")
  implementation("androidx.compose.ui:ui")
  implementation("androidx.compose.material3:material3")

  testImplementation("junit:junit:4.13.2")
  testImplementation("org.json:json:20240303")
}
