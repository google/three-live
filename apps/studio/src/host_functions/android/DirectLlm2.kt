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

import com.google.aetherux.render.StateStore
import java.nio.charset.StandardCharsets
import org.json.JSONArray
import org.json.JSONObject

internal fun AppHostFunctions.callDirectMultimodalLlm(store: StateStore, systemPrompt: String, turns: List<DirectMediaTurn>): String {
  val provider = normalizeProvider(readStr(store, "directProvider", "gemini"))
  val def = providerDefaults[provider] ?: providerDefaults.getValue("gemini")
  val endpoint = readStr(store, "directEndpoint", "").trim().ifEmpty { def.endpoint }
  val model = readStr(store, "directModel", "").trim().ifEmpty { def.model }
  val key = readStr(store, "directApiKey", "").trim()
  if (provider == "gemini") {
    if (key.isEmpty()) error("Gemini API key required")
    val url = resolveGeminiModelEndpoint(store, model, allowDirectEndpoint = true)
    if (!isAllowedDirectEndpoint(url)) error("Endpoint must be https:// or http://localhost")
    val contents = JSONArray()
    for (t in turns) {
      val parts = JSONArray()
      for (p in t.parts) {
        parts.put(JSONObject().put("inlineData", JSONObject().put("mimeType", p.mimeType).put("data", p.base64)))
      }
      if (t.text.isNotEmpty()) parts.put(JSONObject().put("text", t.text))
      if (parts.length() > 0) {
        contents.put(JSONObject().put("role", if (t.role == "assistant") "model" else "user").put("parts", parts))
      }
    }
    val body =
      JSONObject()
        .put("systemInstruction", JSONObject().put("parts", JSONArray().put(JSONObject().put("text", systemPrompt))))
        .put("contents", contents)
        .put("generationConfig", JSONObject().put("temperature", 0.2))
    val headers = mapOf("Content-Type" to "application/json", "x-goog-api-key" to key)
    val (code, text) = httpRequest("POST", url, headers, body.toString().toByteArray(StandardCharsets.UTF_8))
    if (code !in 200..299) error("Gemini HTTP $code: ${text.take(240)}")
    val root = JSONObject(text)
    val blockReason = root.optJSONObject("promptFeedback")?.optString("blockReason", "").orEmpty()
    if (blockReason.isNotEmpty() && blockReason != "BLOCK_REASON_UNSPECIFIED") {
      error("Gemini blocked the request ($blockReason).")
    }
    val cands = root.optJSONArray("candidates") ?: JSONArray()
    val firstCand = cands.optJSONObject(0)
    val finishReason = firstCand?.optString("finishReason", "").orEmpty()
    if (finishReason in setOf("SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII")) {
      error("Gemini stopped generating ($finishReason).")
    }
    val outParts = firstCand?.optJSONObject("content")?.optJSONArray("parts") ?: JSONArray()
    val outText = buildString {
      for (i in 0 until outParts.length()) {
        val p = outParts.optJSONObject(i) ?: continue
        if (!p.optBoolean("thought", false)) append(p.optString("text", ""))
      }
    }
    if (outText.isBlank() && finishReason == "MAX_TOKENS") {
      error("Gemini hit the output token limit before producing code.")
    }
    return outText
  }
  if (!isAllowedDirectEndpoint(endpoint)) error("Endpoint must be https:// or http://localhost")
  if (provider == "anthropic") {
    val headers = mutableMapOf("Content-Type" to "application/json", "anthropic-version" to "2023-06-01")
    if (key.isNotEmpty()) headers["x-api-key"] = key
    val messages = JSONArray()
    for (t in turns) {
      val content = JSONArray()
      for (p in t.parts) {
        val blockType = if (p.mimeType == "application/pdf") "document" else "image"
        content.put(
          JSONObject()
            .put("type", blockType)
            .put("source", JSONObject().put("type", "base64").put("media_type", p.mimeType).put("data", p.base64))
        )
      }
      if (t.text.isNotEmpty()) content.put(JSONObject().put("type", "text").put("text", t.text))
      messages.put(JSONObject().put("role", if (t.role == "assistant") "assistant" else "user").put("content", content))
    }
    val resolvedModel = model.ifEmpty { "claude-sonnet-4-20250514" }
    val body =
      JSONObject()
        .put("model", resolvedModel)
        .put("max_tokens", resolveAnthropicMaxTokens(resolvedModel))
        .put("system", systemPrompt)
        .put("messages", messages)
    val (code, text) = httpRequest("POST", endpoint, headers, body.toString().toByteArray(StandardCharsets.UTF_8))
    if (code !in 200..299) error("Anthropic HTTP $code: ${text.take(240)}")
    val arr = JSONObject(text).optJSONArray("content") ?: JSONArray()
    return buildString {
      for (i in 0 until arr.length()) {
        val b = arr.optJSONObject(i) ?: continue
        if (b.optString("type") == "text") append(b.optString("text"))
      }
    }
  }
  val headers = mutableMapOf("Content-Type" to "application/json")
  if (key.isNotEmpty()) headers["Authorization"] = "Bearer $key"
  val messages = JSONArray().put(JSONObject().put("role", "system").put("content", systemPrompt))
  for (t in turns) {
    val role = if (t.role == "assistant") "assistant" else "user"
    if (t.parts.isEmpty()) {
      messages.put(JSONObject().put("role", role).put("content", t.text))
    } else {
      val content = JSONArray()
      if (t.text.isNotEmpty()) content.put(JSONObject().put("type", "text").put("text", t.text))
      for (p in t.parts) {
        content.put(JSONObject().put("type", "image_url").put("image_url", JSONObject().put("url", "data:${p.mimeType};base64,${p.base64}")))
      }
      messages.put(JSONObject().put("role", role).put("content", content))
    }
  }
  val body = JSONObject().put("temperature", 0.2).put("stream", false).put("messages", messages)
  if (model.isNotEmpty()) body.put("model", model)
  val (code, text) = httpRequest("POST", endpoint, headers, body.toString().toByteArray(StandardCharsets.UTF_8))
  if (code !in 200..299) error("LLM HTTP $code: ${text.take(240)}")
  val choices = JSONObject(text).optJSONArray("choices")
  return choices?.optJSONObject(0)?.optJSONObject("message")?.optString("content", "") ?: ""
}
