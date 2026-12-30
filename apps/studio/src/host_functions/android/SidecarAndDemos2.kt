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

package com.google.aetherux.app.host

import android.net.Uri
import android.util.Base64
import com.google.aetherux.render.StateStore
import java.net.URL
import java.net.URLDecoder
import java.nio.charset.StandardCharsets
import java.util.Locale

internal fun AppHostFunctions.openSceneFromUrl(store: StateStore, raw: String) {
  val gen = urlLoadGen.incrementAndGet()
  runCatching {
      val hashIdx = raw.indexOf('#')
      if (hashIdx >= 0) {
        val frag = raw.substring(hashIdx + 1)
        for (part in frag.split('&')) {
          val eq = part.indexOf('=')
          if (eq <= 0) continue
          val k = part.substring(0, eq)
          val v = URLDecoder.decode(part.substring(eq + 1), "UTF-8")
          if (k == "s" && v.isNotEmpty()) {
            if (v.length > MAX_LINK_PAYLOAD_CHARS) error("Shared scene link is too large")
            val decodedBytes =
              if (v.startsWith("z:")) inflateRaw(Base64.decode(v.substring(2), Base64.URL_SAFE), MAX_LINK_SCRIPT_BYTES)
              else if (v.startsWith("b:")) {
                val b = Base64.decode(v.substring(2), Base64.URL_SAFE)
                if (b.size > MAX_LINK_SCRIPT_BYTES) error("Shared scene link exceeds size limit")
                b
              }
              else error("Unsupported scene link encoding")
            val code = String(decodedBytes, StandardCharsets.UTF_8)
            val prevSnap = captureSceneSnapshot(store)
            localOverrideSession.set(true)
            beginPendingCompile(store, "url", prevSnap, "shared.js", false)
            openLocalScriptFile(store, "shared.js", code, "Shared link", silentLoading = true)
            return
          }
          if (k == "p" && v.isNotEmpty()) {
            val ok = loadDemoById(store, v)
            postState(store) { s ->
              s.setState("createUrlBusy", "false")
              if (ok) {
                s.setState("createModalOpen", "false")
              } else {
                s.setState("createError", "Unknown demo \"$v\"")
              }
            }
            return
          }
        }
      }
      val outerUri = Uri.parse(raw)
      val queryDemo = outerUri.getQueryParameter("demo")?.trim().orEmpty()
      val queryModel = outerUri.getQueryParameter("model")?.trim().orEmpty()
      val explicitConfig = outerUri.getQueryParameter("config")?.trim().orEmpty()
      if (queryModel.isEmpty() && queryDemo.isNotEmpty()) {
        val ok = loadDemoById(store, queryDemo)
        postState(store) { s ->
          s.setState("createUrlBusy", "false")
          if (ok) {
            s.setState("createModalOpen", "false")
          } else {
            s.setState("createError", "Unknown demo \"$queryDemo\"")
          }
        }
        return
      }
      val targetRaw = if (queryModel.isNotEmpty()) queryModel else raw
      val uri = Uri.parse(targetRaw)
      val scheme = (uri.scheme ?: "").lowercase(Locale.US)
      if (scheme != "https" && !(scheme == "http" && isLoopbackUrl(targetRaw))) {
        error("URL must use https:// or http://localhost")
      }
      val path = uri.path ?: ""
      val lower = path.lowercase(Locale.US)
      val name = path.substringAfterLast('/').ifBlank { "model.glb" }
      when {
        lower.endsWith(".gltf") -> {
          error("Direct .gltf URLs aren't supported on Android yet — use .glb or connect a local Bridge.")
        }
        lower.endsWith(".glb") -> {
          val sidecar = fetchModelSidecarConfig(targetRaw, explicitConfig)
          if (gen != urlLoadGen.get()) return
          val glbDefaults = readGlbThreeLiveFromUrl(targetRaw)
          if (gen != urlLoadGen.get()) return
          val mergedConfig = mergeSidecarOverGlbDefaults(glbDefaults, sidecar)
          val prevSnap = captureSceneSnapshot(store)
          localOverrideSession.set(true)
          beginPendingCompile(store, "url", prevSnap, name, false)
          openLocalModelFile(store, targetRaw, name, "", silentLoading = true, sidecar = mergedConfig, configUrl = explicitConfig)
        }
        lower.endsWith(".js") || lower.endsWith(".mjs") -> {
          val (code, body) = httpRequest("GET", targetRaw)
          if (code !in 200..299) error("HTTP $code")
          val sidecar = fetchModelSidecarConfig(targetRaw, explicitConfig)
          if (gen != urlLoadGen.get()) return
          val prevSnap = captureSceneSnapshot(store)
          localOverrideSession.set(true)
          beginPendingCompile(store, "url", prevSnap, name, false)
          openLocalScriptFile(store, name, body, "URL scene", silentLoading = true, sidecar = sidecar)
        }
        else -> error("Unsupported URL (expected .glb or .js)")
      }
    }
    .onFailure { err ->
      clearPendingCompile()
      postState(store) { s ->
        s.setState("createUrlBusy", "false")
        s.setState("createError", err.message ?: err.toString())
      }
    }
}
