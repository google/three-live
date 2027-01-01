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
  id("org.jetbrains.kotlin.plugin.compose")
  `maven-publish`
  signing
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

  publishing {
    singleVariant("release") {
      withSourcesJar()
      withJavadocJar()
    }
  }

  sourceSets { getByName("main") { jniLibs.srcDirs("src/main/jniLibs") } }

  // JVM unit tests load the host cdylib built by `robotics/build.sh host`.
  testOptions.unitTests.all {
    val hostLibDir = file("../dist/host")
    it.systemProperty("java.library.path", hostLibDir.path)
    it.systemProperty("three.live.robotics.testdata", file("../testdata").path)
    it.inputs.files(hostLibDir)
  }
}

kotlin {
  coreLibrariesVersion = "2.0.21"
  compilerOptions {
    jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    // Compose compiler 2.1.x requires K2 (2.0+); targeting Kotlin 2.0 keeps the published AAR
    // readable by Kotlin 1.9+ consumers via Kotlin's N+1 metadata compatibility guarantee.
    languageVersion.set(org.jetbrains.kotlin.gradle.dsl.KotlinVersion.KOTLIN_2_0)
    apiVersion.set(org.jetbrains.kotlin.gradle.dsl.KotlinVersion.KOTLIN_2_0)
  }
}

dependencies {
  api(project(":mobile:android-runtime"))

  implementation(platform("androidx.compose:compose-bom:2024.02.00"))
  api("androidx.compose.ui:ui")
  implementation("androidx.compose.foundation:foundation")
  implementation("androidx.compose.material3:material3")

  testImplementation("junit:junit:4.13.2")
  testImplementation("org.json:json:20240303")
}

publishing {
  publications {
    register<MavenPublication>("release") {
      groupId = "com.google.threelive"
      artifactId = "robotics"
      version = "2.3.1"

      afterEvaluate { from(components["release"]) }

      pom {
        name.set("Three-Live Robotics")
        description.set(
          "Optional articulated robotics FK and stateless .tlrec replay package for Three-Live"
        )
        url.set("https://github.com/google/three-live")
        licenses {
          license {
            name.set("The Apache License, Version 2.0")
            url.set("https://www.apache.org/licenses/LICENSE-2.0.txt")
            distribution.set("repo")
          }
        }
        developers {
          developer {
            id.set("google")
            name.set("Google LLC")
          }
        }
        scm {
          connection.set("scm:git:git://github.com/google/three-live.git")
          developerConnection.set("scm:git:ssh://github.com:google/three-live.git")
          url.set("https://github.com/google/three-live")
        }
      }
    }
  }
  repositories {
    val ghToken = System.getenv("GITHUB_TOKEN")
    if (!ghToken.isNullOrBlank()) {
      maven {
        name = "GitHubPackages"
        url =
          uri(
            "https://maven.pkg.github.com/${System.getenv("GITHUB_REPOSITORY") ?: "google/three-live"}"
          )
        credentials {
          username = System.getenv("GITHUB_ACTOR") ?: "github-actions"
          password = ghToken
        }
      }
    }
    val centralUser = System.getenv("MAVEN_CENTRAL_USERNAME")
    val centralPass = System.getenv("MAVEN_CENTRAL_PASSWORD")
    if (!centralUser.isNullOrBlank() && !centralPass.isNullOrBlank()) {
      maven {
        name = "MavenCentral"
        url =
          uri(
            System.getenv("MAVEN_CENTRAL_REPO_URL")
              ?: "https://ossrh-staging-api.central.sonatype.com/service/local/staging/deploy/maven2/"
          )
        credentials {
          username = centralUser
          password = centralPass
        }
      }
    }
  }
}

signing {
  val gpgKey = System.getenv("MAVEN_GPG_PRIVATE_KEY")
  if (!gpgKey.isNullOrBlank()) {
    useInMemoryPgpKeys(gpgKey, System.getenv("MAVEN_GPG_PASSPHRASE") ?: "")
    sign(publishing.publications)
  }
}
