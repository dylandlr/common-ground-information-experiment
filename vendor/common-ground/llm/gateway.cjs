"use strict";

const {performance} = require("node:perf_hooks");

const MAX_JSON_BYTES = 4 * 1024 * 1024;
const MAX_STREAM_BYTES = 64 * 1024 * 1024;
const MAX_EVENT_CHARS = 1024 * 1024;
const MAX_ACTION_CHARS = 64 * 1024;

class GatewayError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "GatewayError";
    this.code = code;
    this.requestAttempted = false;
    for (const field of ["provider", "status", "retryAfter", "requestAttempted"])
      if (details[field] !== undefined) this[field] = details[field];
  }
}

const fail = (code, message, details) => { throw new GatewayError(code, message, details); };
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const controls = value => /[\u0000-\u001f\u007f]/.test(value);

function setting(env, key) {
  const value = env[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || controls(value))
    fail("CONFIG_INVALID", "A gateway environment setting has an invalid value.");
  return value.trim() || null;
}

function positiveInteger(value, name, minimum, maximum) {
  if (value === null) return null;
  if (!/^[1-9][0-9]*$/.test(value))
    fail("CONFIG_PARAMETER", "Invalid gateway " + name + " setting.");
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < minimum || number > maximum)
    fail("CONFIG_PARAMETER", "Gateway " + name + " is outside the supported range.");
  return number;
}

function temperature(value) {
  if (value === null) return null;
  if (!/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(value))
    fail("CONFIG_PARAMETER", "Invalid gateway temperature setting.");
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 2)
    fail("CONFIG_PARAMETER", "Gateway temperature must be between zero and two.");
  return number;
}

function endpoints(env) {
  const explicit = setting(env, "POLIS_CHAT_URL");
  if (!explicit) fail("CONFIG_URL", "Configure an explicit chat-completions endpoint with POLIS_CHAT_URL.");
  let chat;
  try { chat = new URL(explicit); }
  catch { fail("CONFIG_URL", "The gateway endpoint is not a valid URL."); }
  if (chat.username || chat.password || chat.hash || !["https:", "http:"].includes(chat.protocol))
    fail("CONFIG_URL", "Gateway URLs must use HTTP or HTTPS without embedded credentials or a fragment.");
  // Plain HTTP remains available only for local compatibility/test gateways.
  if (chat.protocol === "http:" &&
      !["localhost", "127.0.0.1", "[::1]"].includes(chat.hostname.toLowerCase()))
    fail("CONFIG_URL", "Remote gateways require HTTPS; HTTP is limited to loopback gateways.");
  const models = new URL(chat);
  models.pathname = /\/chat\/completions\/?$/.test(chat.pathname)
    ? chat.pathname.replace(/\/chat\/completions\/?$/, "/models")
    : new URL("models", chat).pathname;
  return {chat, models};
}

function authentication(env) {
  const key = setting(env, "POLIS_CHAT_TOKEN");
  if (key && /\s/.test(key)) fail("AUTH_INVALID", "The gateway API key contains invalid whitespace.");
  return key ? {Authorization: "Bearer " + key} : {};
}

function gatewayConfig(env = process.env) {
  if (!object(env)) fail("CONFIG_INVALID", "Gateway environment settings must be an object.");
  const {chat, models} = endpoints(env);
  const headers = authentication(env);
  const maxValue = setting(env, "POLIS_CHAT_MAX_TOKENS");
  const temperatureValue = setting(env, "POLIS_CHAT_TEMPERATURE");
  const stream = setting(env, "POLIS_CHAT_STREAM");
  if (stream !== null && stream !== "true" && stream !== "false") {
    fail("CONFIG_PARAMETER", "POLIS_CHAT_STREAM must be true or false.");
  }
  return Object.freeze({
    provider: "generic",
    // Only origin/path are public. A generic gateway's query string may itself
    // contain sensitive routing data; the private request URL is resolved again.
    url: chat.origin + chat.pathname,
    modelsUrl: models.origin + models.pathname,
    hasApiKey: Boolean(headers.Authorization),
    stream: stream === "true",
    timeoutMs: positiveInteger(setting(env, "POLIS_CHAT_TIMEOUT_MS"), "timeout", 1000, 3600000) ?? 180000,
    maxTokensOverride: positiveInteger(maxValue, "maximum token count", 1, 1000000),
    temperatureOverride: temperature(temperatureValue),
    defaultMaxTokens: 256,
  });
}

function modelId(model) {
  if (typeof model !== "string" || controls(model)) fail("INPUT_MODEL", "Invalid gateway model identifier.");
  const value = (model.startsWith("api:") ? model.slice(4) : model).trim();
  if (!value || value.length > 256) fail("INPUT_MODEL", "Invalid gateway model identifier.");
  return value;
}

function parameters(config) {
  return {
    temperature: config.temperatureOverride ?? 0.3,
    max_tokens: config.maxTokensOverride ?? config.defaultMaxTokens,
  };
}

function retryAfter(response) {
  const raw = response.headers?.get?.("retry-after");
  if (typeof raw !== "string" || raw.length > 100) return undefined;
  if (/^[0-9]+$/.test(raw.trim())) {
    const seconds = Number(raw.trim());
    return Number.isSafeInteger(seconds) ? seconds : undefined;
  }
  const instant = Date.parse(raw);
  return Number.isFinite(instant) ? Math.max(0, Math.ceil((instant - Date.now()) / 1000)) : undefined;
}

function transportError(error, provider, requestAttempted) {
  const timeout = error?.name === "AbortError" || error?.name === "TimeoutError";
  return new GatewayError(timeout ? "GATEWAY_TIMEOUT" : "GATEWAY_NETWORK",
    timeout ? "The gateway request timed out; it was not retried." : "The gateway connection failed or refused a redirect; it was not retried.",
    {provider, requestAttempted});
}

async function request(url, options, config, fetchImpl, inference) {
  if (typeof fetchImpl !== "function") fail("CONFIG_FETCH", "A fetch implementation is required.");
  let response;
  try {
    response = await fetchImpl(url.href, {...options, redirect: "error", signal: AbortSignal.timeout(config.timeoutMs)});
  } catch (error) { throw transportError(error, config.provider, inference); }
  const status = response?.status;
  const details = {provider: config.provider, requestAttempted: inference};
  if (Number.isInteger(status)) details.status = status;
  if (response?.redirected || (Number.isInteger(status) && status >= 300 && status < 400) || status === 0)
    fail("GATEWAY_REDIRECT", "Gateway redirects are refused; the response was rejected.", details);
  if (!Number.isInteger(status) || status < 200 || status > 599)
    fail("GATEWAY_PROTOCOL", "The gateway returned an invalid HTTP response.", details);
  if (status >= 400) {
    details.retryAfter = retryAfter(response);
    const category = status === 401 || status === 403 ? "authentication was rejected" :
      status === 429 ? "rate or quota limit was reached" : "request failed";
    fail("GATEWAY_HTTP_" + status, "The gateway " + category + " (HTTP " + status + "); the request was not retried.", details);
  }
  return response;
}

async function textBody(response, limit, onText) {
  const reader = response.body?.getReader?.();
  if (!reader) {
    if (typeof response.text !== "function") fail("GATEWAY_PROTOCOL", "The gateway response has no readable body.");
    let text;
    try { text = await response.text(); }
    catch { fail("GATEWAY_BODY", "The gateway response could not be read completely."); }
    if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > limit)
      fail("GATEWAY_BODY_LIMIT", "The gateway response exceeded its size limit.");
    onText(text);
    return;
  }
  const decoder = new TextDecoder("utf-8", {fatal: true});
  let bytes = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      if (!(part.value instanceof Uint8Array)) fail("GATEWAY_PROTOCOL", "The gateway stream contained an invalid chunk.");
      bytes += part.value.byteLength;
      if (bytes > limit) fail("GATEWAY_BODY_LIMIT", "The gateway response exceeded its size limit.");
      let text;
      try { text = decoder.decode(part.value, {stream: true}); }
      catch { fail("GATEWAY_UTF8", "The gateway response contains invalid UTF-8."); }
      onText(text);
    }
    let tail;
    try { tail = decoder.decode(); }
    catch { fail("GATEWAY_UTF8", "The gateway response ends inside a UTF-8 character."); }
    if (tail) onText(tail);
  } catch (error) {
    try { await reader.cancel(); } catch {}
    if (error instanceof GatewayError) throw error;
    fail("GATEWAY_BODY", "The gateway response was interrupted before completion.");
  } finally { reader.releaseLock(); }
}

async function jsonBody(response) {
  if (!response.body?.getReader && typeof response.text !== "function" && typeof response.json === "function") {
    try { return await response.json(); }
    catch { fail("GATEWAY_JSON", "The gateway returned invalid JSON."); }
  }
  let raw = "";
  await textBody(response, MAX_JSON_BYTES, chunk => { raw += chunk; });
  try { return JSON.parse(raw); }
  catch { fail("GATEWAY_JSON", "The gateway returned invalid JSON."); }
}

function usageValue(value) {
  if (value === undefined || value === null) return null;
  if (!object(value)) fail("GATEWAY_USAGE", "The gateway returned invalid token usage.");
  const result = {};
  const fields = ["prompt_tokens", "completion_tokens", "total_tokens", "input_tokens", "output_tokens"];
  for (const field of fields) if (value[field] !== undefined) {
    if (!Number.isSafeInteger(value[field]) || value[field] < 0)
      fail("GATEWAY_USAGE", "The gateway returned invalid token usage.");
    result[field] = value[field];
  }
  for (const field of ["prompt_tokens_details", "completion_tokens_details", "input_tokens_details", "output_tokens_details"]) {
    if (value[field] === undefined || value[field] === null) continue;
    if (!object(value[field])) fail("GATEWAY_USAGE", "The gateway returned invalid token usage details.");
    const details = {};
    for (const key of ["cached_tokens", "audio_tokens", "reasoning_tokens", "accepted_prediction_tokens", "rejected_prediction_tokens"]) {
      if (value[field][key] === undefined) continue;
      if (!Number.isSafeInteger(value[field][key]) || value[field][key] < 0)
        fail("GATEWAY_USAGE", "The gateway returned invalid token usage details.");
      details[key] = value[field][key];
    }
    result[field] = details;
  }
  return result;
}

function finish(value, required) {
  if (value === undefined || value === null) {
    if (required) fail("GATEWAY_TRUNCATED", "The gateway stream ended without a finish reason.");
    return null;
  }
  if (value !== "stop") fail("GATEWAY_INCOMPLETE", "The gateway did not finish a complete action response.");
  return value;
}

function metadataOnly(message) {
  const allowed = new Set(["id", "object", "created", "model", "choices", "usage", "system_fingerprint", "service_tier"]);
  return Object.keys(message).every(key => allowed.has(key)) &&
    typeof message.id === "string" &&
    message.object === "chat.completion.chunk" &&
    Number.isSafeInteger(message.created) && message.created >= 0 &&
    typeof message.model === "string" && message.model.length > 0 &&
    (message.system_fingerprint === undefined || message.system_fingerprint === null || typeof message.system_fingerprint === "string") &&
    (message.service_tier === undefined || message.service_tier === null || typeof message.service_tier === "string");
}

function completionEnvelope(message, done) {
  const allowed = new Set(["id", "object", "created", "model", "choices", "usage", "system_fingerprint", "service_tier"]);
  return Object.keys(message).every(key => allowed.has(key) ||
    // A gateway may include provider metadata on an empty post-stop chunk,
    // before the inner DONE. It is never action content or returned data.
    (!done && key === "provider_specific_fields" && (message[key] === null || object(message[key]))));
}

function answerContent() {
  const opening = "<think>", closing = "</think>";
  let state = "prefix", pending = "", content = "", discardedCharacters = 0, nativePrefix = false;
  const invalid = () => fail("GATEWAY_STREAM_REASONING", "The gateway returned an invalid reasoning boundary.");
  function answer(text) {
    content += text;
    if (content.length > MAX_ACTION_CHARS) fail("GATEWAY_BODY_LIMIT", "The gateway action response exceeded its size limit.");
    if (content.includes(opening) || content.includes(closing)) invalid();
  }
  function push(text, nativeThinking = false) {
    if (nativeThinking && text.length) {
      if (state === "answer") invalid();
      if (state === "prefix") nativePrefix = true;
    }
    if (state === "answer") { answer(text); return; }
    pending += text;
    if (state === "prefix") {
      pending = pending.trimStart();
      if (!pending || opening.startsWith(pending)) return;
      if (!pending.startsWith(opening)) {
        if (nativePrefix) invalid();
        state = "answer"; answer(pending); pending = ""; return;
      }
      state = "thinking"; pending = pending.slice(opening.length);
    }
    discardedCharacters += pending.length;
    if (discardedCharacters > MAX_EVENT_CHARS) fail("GATEWAY_BODY_LIMIT", "The gateway reasoning prefix exceeded its size limit.");
    const nested = pending.indexOf(opening), end = pending.indexOf(closing);
    if (nested >= 0 && (end < 0 || nested < end)) invalid();
    if (end >= 0) {
      if (nativeThinking && pending.slice(end + closing.length).trim()) invalid();
      state = "answer"; answer(pending.slice(end + closing.length)); pending = ""; return;
    }
    // Retain only a possible split tag, never the reasoning body. The entire
    // response still has the independent byte limit enforced by textBody().
    let keep = 0;
    for (let length = 1; length < closing.length && length <= pending.length; length++) {
      const tail = pending.slice(-length);
      if (opening.startsWith(tail) || closing.startsWith(tail)) keep = length;
    }
    pending = keep ? pending.slice(-keep) : "";
  }
  function value() {
    if (state === "thinking" || (state === "prefix" && pending)) invalid();
    return content;
  }
  return {push, value};
}

async function streamedAnswer(response) {
  const type = response.headers?.get?.("content-type");
  if (type && !/^text\/event-stream(?:\s*;|$)/i.test(type.trim()))
    fail("GATEWAY_STREAM_TYPE", "The gateway did not return an event stream.");
  let buffer = "", scanFrom = 0, fields = [], eventChars = 0, eventType = "", usage = null, reason = null, done = false;
  const answer = answerContent();
  function dispatch() {
    if (eventType === "error") fail("GATEWAY_STREAM_ERROR", "The gateway reported a streaming error.");
    const data = fields.join("\n"); fields = []; eventChars = 0; eventType = "";
    if (!data) return;
    if (data === "[DONE]") { finish(reason, true); done = true; return; }
    let message;
    try { message = JSON.parse(data); }
    catch { fail("GATEWAY_SSE_JSON", "The gateway stream contains malformed JSON."); }
    if (!object(message) || message.error !== undefined)
      fail("GATEWAY_STREAM_ERROR", "The gateway reported an invalid streaming response.");
    const reported = usageValue(message.usage);
    if (reported !== null) usage = {...(usage || {}), ...reported};
    if (!Array.isArray(message.choices) || message.choices.length > 1)
      fail("GATEWAY_STREAM_CHOICES", "The gateway stream has an invalid choice set.");
    if (!message.choices.length) {
      if (reported === null && !metadataOnly(message)) fail("GATEWAY_STREAM_CHOICES", "The gateway stream has no valid choice, usage or metadata.");
      if ((done || reason !== null) && !completionEnvelope(message, done))
        fail("GATEWAY_STREAM_EXTRA", "The gateway sent an invalid completion trailer.");
      return;
    }
    const choice = message.choices[0];
    if (!object(choice) || (choice.index !== undefined && choice.index !== 0))
      fail("GATEWAY_STREAM_CHOICES", "The gateway stream selected an unexpected choice.");
    if (choice.delta !== undefined && !object(choice.delta))
      fail("GATEWAY_STREAM_DELTA", "The gateway stream contains an invalid content delta.");
    const delta = choice.delta || {};
    if (delta.refusal || delta.tool_calls || delta.function_call)
      fail("GATEWAY_ACTION", "The gateway did not return a direct action response.");
    if ((done || reason !== null) && !completionEnvelope(message, done))
      fail("GATEWAY_STREAM_EXTRA", "The gateway sent an invalid completion trailer.");
    // Some streaming gateways emit nested completion markers: an inner DONE can be followed by empty content
    // heartbeats, a repeated stop and an outer DONE. Accept only empty trailers
    // and continue validating the stream to EOF; never discard later payloads.
    if (done || reason !== null) {
      if (Object.keys(choice).some(key => !["index", "delta", "finish_reason", "logprobs"].includes(key)) ||
          (choice.logprobs !== undefined && choice.logprobs !== null) ||
          Object.keys(delta).some(key => !["content", "role"].includes(key)) ||
          (delta.role !== undefined && delta.role !== "assistant") ||
          (delta.content !== undefined && delta.content !== null && delta.content !== ""))
        fail("GATEWAY_STREAM_EXTRA", "The gateway sent content or an invalid trailer after finishing its answer.");
    }
    if (delta.content !== undefined && delta.content !== null) {
      if (typeof delta.content !== "string") fail("GATEWAY_STREAM_DELTA", "The gateway stream contains a non-text content delta.");
      let nativeThinking = false;
      if (delta.thinking_blocks !== undefined && delta.thinking_blocks !== null) {
        if (!Array.isArray(delta.thinking_blocks) || delta.thinking_blocks.some(block => !object(block) || !["thinking", "redacted_thinking"].includes(block.type)))
          fail("GATEWAY_STREAM_REASONING", "The gateway returned invalid native reasoning metadata.");
        nativeThinking = delta.thinking_blocks.length > 0;
      }
      // Some providers mirror reasoning into content and surround
      // it with <think> tags; cached chunks retain the tags but omit metadata.
      // Preserve those boundaries while discarding the reasoning itself. Never
      // extract an action from a native reasoning block without that boundary.
      answer.push(delta.content, nativeThinking);
    }
    // reasoning, reasoning_content, and other internal trace fields are never
    // appended, returned, recorded, or echoed in an error.
    if (choice.finish_reason !== undefined && choice.finish_reason !== null) {
      if (reason !== null && reason !== choice.finish_reason)
        fail("GATEWAY_STREAM_EXTRA", "The gateway returned inconsistent finish reasons.");
      reason = finish(choice.finish_reason, true);
    }
  }
  function line(value) {
    if (value === "") { dispatch(); return; }
    if (value.startsWith(":")) return;
    const colon = value.indexOf(":"), name = colon < 0 ? value : value.slice(0, colon);
    let data = colon < 0 ? "" : value.slice(colon + 1);
    if (data.startsWith(" ")) data = data.slice(1);
    if (name === "data") {
      fields.push(data);
      eventChars += data.length + 1;
      if (eventChars > MAX_EVENT_CHARS || fields.length > 8192)
        fail("GATEWAY_BODY_LIMIT", "A gateway stream event exceeded its size limit.");
    } else if (name === "event") eventType = data;
  }
  function lines(final = false) {
    while (true) {
      let index = scanFrom;
      while (index < buffer.length && buffer[index] !== "\r" && buffer[index] !== "\n") index++;
      if (index === buffer.length) { scanFrom = index; break; }
      if (!final && buffer[index] === "\r" && index === buffer.length - 1) { scanFrom = index; break; }
      const width = buffer[index] === "\r" && buffer[index + 1] === "\n" ? 2 : 1;
      const value = buffer.slice(0, index); buffer = buffer.slice(index + width); scanFrom = 0;
      line(value);
    }
    if (buffer.length > MAX_EVENT_CHARS) fail("GATEWAY_BODY_LIMIT", "A gateway stream line exceeded its size limit.");
  }
  await textBody(response, MAX_STREAM_BYTES, text => { buffer += text; lines(); });
  lines(true);
  // A fully delimited inner DONE already completed the answer. Some wrappers
  // omit the final blank line on their redundant outer marker or empty trailer.
  // Validate that remainder normally; never use EOF to complete the first DONE.
  if (done && (buffer.length || fields.length || eventType)) {
    if (buffer.length) { line(buffer); buffer = ""; }
    if (fields.length || eventType) dispatch();
  }
  if (buffer.length || fields.length || eventType || !done)
    fail("GATEWAY_TRUNCATED", "The gateway stream ended before a complete event and completion marker.");
  return {content: answer.value(), usage, finishReason: finish(reason, true)};
}

async function ordinaryAnswer(response) {
  const message = await jsonBody(response);
  if (!object(message) || message.error !== undefined || !Array.isArray(message.choices) || message.choices.length !== 1)
    fail("GATEWAY_JSON_RESPONSE", "The gateway returned an invalid chat response.");
  const choice = message.choices[0];
  if (!object(choice) || !object(choice.message) || typeof choice.message.content !== "string" ||
      choice.message.refusal || choice.message.tool_calls || choice.message.function_call)
    fail("GATEWAY_ACTION", "The gateway did not return a direct action response.");
  return {content: choice.message.content, usage: usageValue(message.usage), finishReason: finish(choice.finish_reason, false)};
}

function actionValue(content, legal) {
  let raw = content.trim();
  if (raw.startsWith("```")) {
    const fence = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(raw);
    if (!fence) fail("GATEWAY_ACTION_JSON", "The gateway returned an invalid fenced action response.");
    raw = fence[1].trim();
  }
  // A single-field object grammar also rejects duplicate action keys, which
  // JSON.parse alone would otherwise silently accept by retaining the last key.
  const match = /^\{\s*"action"\s*:\s*("(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*")\s*\}$/.exec(raw);
  if (!match) fail("GATEWAY_ACTION_JSON", "The gateway must return one JSON object containing only an action field.");
  let action;
  try { action = JSON.parse(match[1]); }
  catch { fail("GATEWAY_ACTION_JSON", "The gateway returned malformed action JSON."); }
  if (!legal.includes(action)) fail("GATEWAY_ACTION_ILLEGAL", "The gateway selected an unavailable action.");
  return action;
}

function validateModels(models, {env = process.env} = {}) {
  const config = gatewayConfig(env);
  if (!Array.isArray(models) || !models.length) fail("INPUT_MODEL", "Provider preflight requires at least one API model.");
  const requested = [...new Set(models.map(modelId))];
  return {provider: config.provider, config, models: requested,
    parameters: requested.map(model => ({model, ...parameters(config)})), checkedOffline: true};
}

async function preflight(models, {env = process.env, fetchImpl = global.fetch} = {}) {
  const {config, models: requested} = validateModels(models, {env});
  const {models: url} = endpoints(env), headers = authentication(env);
  const response = await request(url, {method: "GET", headers: {...headers, Accept: "application/json"}}, config, fetchImpl, false);
  let data;
  try { data = await jsonBody(response); }
  catch (error) {
    if (error instanceof GatewayError) { error.provider = config.provider; throw error; }
    fail("GATEWAY_MODELS", "The gateway model list could not be read.", {provider: config.provider});
  }
  const entries = object(data) && (Array.isArray(data.data) ? data.data : Array.isArray(data.models) ? data.models : null);
  if (!entries || entries.some(entry => !object(entry) || typeof entry.id !== "string" || !entry.id.length))
    fail("GATEWAY_MODELS", "The gateway returned an invalid model list.", {provider: config.provider});
  const available = new Set(entries.map(entry => entry.id));
  if (requested.some(model => !available.has(model)))
    fail("MODEL_UNAVAILABLE", "At least one configured model is unavailable in the gateway model list.", {provider: config.provider});
  return {provider: config.provider, models: requested, availableModelCount: available.size, checked: true};
}

async function chooseAction(model, observation, legal, instructions, {env = process.env, fetchImpl = global.fetch} = {}) {
  const config = gatewayConfig(env), id = modelId(model), parameterValues = parameters(config);
  if (!Array.isArray(legal) || !legal.length || legal.length > 256 ||
      legal.some(action => typeof action !== "string" || !action.length || action.length > 128 || controls(action)) ||
      new Set(legal).size !== legal.length)
    fail("INPUT_LEGAL", "A nonempty, unique legal-action menu is required.");
  if (!object(observation) || typeof instructions !== "string" || !instructions.trim() || instructions.length > 65536)
    fail("INPUT_OBSERVATION", "A valid observation and instruction string are required.");
  let prompt;
  try { prompt = JSON.stringify(observation); }
  catch { fail("INPUT_OBSERVATION", "The observation cannot be encoded as JSON."); }
  if (typeof prompt !== "string" || prompt.length > MAX_JSON_BYTES)
    fail("INPUT_OBSERVATION", "The observation cannot be encoded within its size limit.");
  const body = {model: id, messages: [
    {role: "system", content: instructions + "\nReturn exactly one JSON object with only an action field. Allowed action values: " + JSON.stringify(legal) + "."},
    {role: "user", content: prompt},
  ], ...parameterValues, stream: config.stream};
  if (config.stream) body.stream_options = {include_usage: true};
  body.response_format = {type: "json_schema", json_schema: {name: "town_action", strict: true,
    schema: {type: "object", properties: {action: {type: "string", enum: legal}}, required: ["action"], additionalProperties: false}}};
  const {chat: url} = endpoints(env), headers = authentication(env);
  const started = performance.now();
  let response;
  try {
    response = await request(url, {method: "POST", headers: {...headers, "Content-Type": "application/json",
      Accept: config.stream ? "text/event-stream" : "application/json"}, body: JSON.stringify(body)}, config, fetchImpl, true);
    const answer = config.stream ? await streamedAnswer(response) : await ordinaryAnswer(response);
    const action = actionValue(answer.content, legal);
    return {action, usage: answer.usage, finishReason: answer.finishReason, provider: config.provider,
      latencyMs: Math.max(0, Math.round(performance.now() - started))};
  } catch (error) {
    if (error instanceof GatewayError) {
      // If request() failed before calling fetch (e.g. no fetch function), it
      // remains false. Errors from reading/validating an obtained response are
      // definitely after the one POST attempt.
      if (response) error.requestAttempted = true;
      error.provider = config.provider;
      throw error;
    }
    throw transportError(error, config.provider, true);
  }
}

module.exports = {gatewayConfig, validateModels, preflight, chooseAction};
