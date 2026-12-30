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

// Optional Filament renderer for three-live. The core `:mobile:android` library stays free of
// rendering dependencies; apps opt in by adding this module and calling
// ThreeLiveFilament.install().

import java.net.URL
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest

plugins {
  id("com.android.library")
  id("org.jetbrains.kotlin.android")
  `maven-publish`
  signing
}

val filamentVersion = "1.75.1"
val compiledMaterialsDir = layout.buildDirectory.dir("generated/filamentAssets")

val compileFilamentMaterials by tasks.registering {
  val matDir = layout.projectDirectory.dir("src/main/materials")
  val outDir = compiledMaterialsDir
  val matcCacheDir = layout.buildDirectory.dir("matc/$filamentVersion")
  inputs.dir(matDir)
  outputs.dir(outDir)

  // The splat material has a built-in ubershader fallback; every other material is required.
  val optional = setOf("splat")

  // Each material is checked in compiled, because matc needs a newer glibc than JitPack has. After
  // changing a .mat file or filamentVersion, run this task with -PupdateMaterials and commit.
  val update = project.hasProperty("updateMaterials")
  inputs.property("update", update)

  doLast {
    val outRoot = outDir.get().asFile.resolve("materials")
    outRoot.mkdirs()

    val osName = System.getProperty("os.name").lowercase()
    val platformTag =
      when {
        osName.contains("mac") || osName.contains("darwin") -> "mac"
        osName.contains("win") -> "windows"
        else -> "linux"
      }
    val exeSuffix = if (platformTag == "windows") ".exe" else ""
    val matcRoot = matcCacheDir.get().asFile
    val matcBin = matcRoot.resolve("filament/bin/matc$exeSuffix")

    fun ensureMatc() {
      if (matcBin.canExecute()) return
      matcRoot.mkdirs()
      val archive = matcRoot.resolve("filament-v$filamentVersion-$platformTag.tgz")
      val downloadUrl =
        "https://github.com/google/filament/releases/download/v$filamentVersion/filament-v$filamentVersion-$platformTag.tgz"
      URL(downloadUrl).openStream().use { input ->
        Files.copy(input, archive.toPath(), StandardCopyOption.REPLACE_EXISTING)
      }
      project.copy {
        from(project.tarTree(project.resources.gzip(archive))) {
          include("filament/bin/matc$exeSuffix")
        }
        into(matcRoot)
      }
      matcBin.setExecutable(true)
    }

    for (matFile in matDir.asFile.listFiles { f -> f.extension == "mat" }!!.sorted()) {
      val name = matFile.nameWithoutExtension
      val targetFile = outRoot.resolve("$name.filamat")
      val prebuilt = matFile.resolveSibling("$name.filamat")
      val stamp = matFile.resolveSibling("$name.filamat.sha256")
      val expected =
        MessageDigest.getInstance("SHA-256")
          .digest("$filamentVersion\n${matFile.readText().replace("\r\n", "\n")}".toByteArray())
          .joinToString("") { "%02x".format(it) }
      if (prebuilt.exists() && !update) {
        if (!stamp.exists() || stamp.readText().trim() != expected) {
          throw GradleException(
            "$name.filamat is out of date. Run " +
              "./gradlew :mobile:android-filament:compileFilamentMaterials -PupdateMaterials"
          )
        }
        Files.copy(prebuilt.toPath(), targetFile.toPath(), StandardCopyOption.REPLACE_EXISTING)
        continue
      }
      try {
        ensureMatc()
        val execResult = project.exec {
          isIgnoreExitValue = true
          commandLine(
            matcBin.absolutePath,
            "-p",
            "mobile",
            "-a",
            "opengl",
            "-a",
            "vulkan",
            "-S",
            "-o",
            targetFile.absolutePath,
            matFile.absolutePath,
          )
        }
        if (execResult.exitValue != 0) throw GradleException("matc exited with ${execResult.exitValue}")
        if (update) {
          targetFile.copyTo(prebuilt, overwrite = true)
          stamp.writeText("$expected\n")
        }
      } catch (e: Throwable) {
        targetFile.delete()
        if (name !in optional) throw GradleException("Could not compile $name.mat: ${e.message}", e)
        logger.warn("Could not compile $name.mat (${e.message}); using the built-in fallback.")
      }
    }
  }
}

base { archivesName.set("three-live-filament") }

android {
  namespace = "com.google.threelive.filament"
  compileSdk = 34

  sourceSets { getByName("main") { assets.srcDir(compiledMaterialsDir) } }

  defaultConfig {
    minSdk = 24
    targetSdk = 34
    ndk { abiFilters.addAll(listOf("arm64-v8a", "x86_64", "armeabi-v7a")) }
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

  publishing {
    singleVariant("release") {
      withSourcesJar()
      withJavadocJar()
    }
  }
}

tasks.withType<org.jetbrains.kotlin.gradle.tasks.KotlinCompile>().configureEach {
  compilerOptions {
    jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
  }
}

dependencies {
  api(project(":mobile:android-runtime"))

  // Keep in sync with mobile/examples/android_compose/build.gradle.kts.
  api("com.google.android.filament:filament-android:$filamentVersion")
  api("com.google.android.filament:gltfio-android:$filamentVersion")
  compileOnly("com.google.android.filament:filamat-android:$filamentVersion")

  testImplementation("junit:junit:4.13.2")
}

tasks.named("preBuild") { dependsOn(compileFilamentMaterials) }

publishing {
  publications {
    register<MavenPublication>("release") {
      groupId = "com.google.threelive"
      artifactId = "filament"
      version = "2.2.1"
      afterEvaluate { from(components["release"]) }

      pom {
        name.set("Three-Live Filament Renderer")
        description.set("Optional Filament renderer for three-live scenes on Android")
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
