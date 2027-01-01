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

plugins {
  id("com.android.application") version "8.13.0" apply false
  id("com.android.library") version "8.13.0" apply false
  id("org.jetbrains.kotlin.android") version "2.1.20" apply false
  id("org.jetbrains.kotlin.plugin.compose") version "2.1.20" apply false
}

// Kotlin compilers only read libraries built for their own version or the next one, so apps on
// Kotlin 1.9 can't use libraries built for 2.1. These libraries keep targeting 1.9.
// `android-scenecore` isn't listed because Jetpack SceneCore itself is built for 2.1.
val kotlin19Libraries =
  setOf(
    ":mobile:android-runtime",
    ":mobile:android-kernels",
    ":mobile:android",
    ":mobile:android-filament",
    ":mobile:android-arcore",
    ":mobile:android-firebase-ai",
    ":mobile:android-detect-mlkit",
    ":mobile:android-hands-androidxr",
    ":mobile:android-hands-mediapipe",
    ":simulation:android",
  )

subprojects {
  if (path !in kotlin19Libraries) return@subprojects
  plugins.withId("org.jetbrains.kotlin.android") {
    extensions.configure<org.jetbrains.kotlin.gradle.dsl.KotlinAndroidProjectExtension> {
      coreLibrariesVersion = "1.9.22"
      compilerOptions {
        languageVersion.set(org.jetbrains.kotlin.gradle.dsl.KotlinVersion.KOTLIN_1_9)
        apiVersion.set(org.jetbrains.kotlin.gradle.dsl.KotlinVersion.KOTLIN_1_9)
      }
    }
  }
}
