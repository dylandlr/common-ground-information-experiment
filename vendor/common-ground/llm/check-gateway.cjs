"use strict";
// Mock responses only. These fixtures are inert strings, not credentials. Every
// call supplies an explicit environment; the real process environment is unused.
const assert = require("node:assert/strict");
const {test, after} = require("node:test");
const {gatewayConfig, preflight, chooseAction} = require("./gateway.cjs");

const originalFetch = global.fetch;
let forbiddenFetchCalls = 0;
global.fetch = async () => { forbiddenFetchCalls++; throw Error("Real network is forbidden in gateway checks"); };
after(() => { global.fetch = originalFetch; assert.equal(forbiddenFetchCalls, 0); });

const GENERIC = Object.freeze({POLIS_CHAT_URL: "https://fixture.invalid/v1/chat/completions", POLIS_CHAT_TOKEN: "fixture-generic-key"});
const STREAMING = Object.freeze({...GENERIC, POLIS_CHAT_STREAM: "true"});
const MODEL = "fixture-model";
const LEGAL = ["rest", "forage"];
const OBSERVATION = {energy: 9, food: 2};
const INSTRUCTIONS = "Choose one legal action.";
const event = (data, newline = "\n") => "data: " + (typeof data === "string" ? data : JSON.stringify(data)) + newline + newline;
const chunk = (delta, finishReason = null) => ({choices: [{index: 0, delta, finish_reason: finishReason}]});
const answerStream = (content = '{"action":"rest"}', extra = "") =>
  event(chunk({content})) + event(chunk({}, "stop")) + extra + event("[DONE]");

function streaming(raw, {oneByte = false, type = "text/event-stream; charset=utf-8", bytes = null, failAfter = false} = {}) {
  const encoded = bytes || new TextEncoder().encode(raw);
  let offset = 0;
  const body = new ReadableStream({pull(controller) {
    if (offset >= encoded.length) {
      if (failAfter) controller.error(Error("fixture transport body detail")); else controller.close();
      return;
    }
    const end = Math.min(encoded.length, offset + (oneByte ? 1 : 37));
    controller.enqueue(encoded.slice(offset, end)); offset = end;
  }});
  return new Response(body, {status: 200, headers: {"Content-Type": type}});
}

function ordinary(content = '{"action":"rest"}', other = {}) {
  return new Response(JSON.stringify({choices: [{message: {content}, finish_reason: "stop"}], ...other}),
    {status: 200, headers: {"Content-Type": "application/json"}});
}

function fixture(handler) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({url, options});
    return handler(url, options, calls.length);
  };
  return {calls, fetchImpl};
}

function choose(fetchImpl, env = STREAMING, model = MODEL, legal = LEGAL) {
  return chooseAction(model, OBSERVATION, legal, INSTRUCTIONS, {env, fetchImpl});
}

function errorIs(code, attempted, status) {
  return error => {
    assert.equal(error.code, code);
    assert.equal(error.requestAttempted, attempted);
    if (status !== undefined) assert.equal(error.status, status);
    assert(!JSON.stringify(error).includes("fixture-secret-reflection"));
    assert(!error.message.includes("fixture-secret-reflection"));
    return true;
  };
}

test("explicit gateway URL is required and remote HTTP is refused before a request", async () => {
  const network = fixture(() => { throw Error("not reachable"); });
  for (const env of [{}, {POLIS_CHAT_URL: "http://fixture.invalid/v1/chat/completions"}]) {
    await assert.rejects(choose(network.fetchImpl, env), errorIs("CONFIG_URL", false));
  }
  assert.equal(network.calls.length, 0);
});

test("unsafe credentials fail without echoing values", () => {
  assert.throws(() => gatewayConfig({...GENERIC, POLIS_CHAT_TOKEN: "fixture-secret-reflection\r\nInjected: yes"}), errorIs("CONFIG_INVALID", false));
  assert.throws(() => gatewayConfig({POLIS_CHAT_URL: "https://fixture-secret-reflection:fixture@fixture.invalid/"}), errorIs("CONFIG_URL", false));
});

test("streaming requests are sent with requested usage, a strict action schema and the selected output limit", async () => {
  const network = fixture(() => streaming(answerStream()));
  await choose(network.fetchImpl);
  const body = JSON.parse(network.calls[0].options.body);
  assert.equal(body.stream, true); assert.deepEqual(body.stream_options, {include_usage: true});
  assert.equal(body.max_tokens, 256); assert.equal(body.temperature, 0.3);
  assert.equal(body.model, MODEL); assert.equal(body.messages[1].content, JSON.stringify(OBSERVATION));
  assert(body.messages[0].content.includes(JSON.stringify(LEGAL)));
  assert.deepEqual(body.response_format, {type: "json_schema", json_schema: {name: "town_action", strict: true,
    schema: {type: "object", properties: {action: {type: "string", enum: LEGAL}}, required: ["action"], additionalProperties: false}}});
});

test("valid overrides apply and invalid numeric or stream overrides are rejected", async () => {
  const network = fixture(() => streaming(answerStream()));
  await choose(network.fetchImpl, {...STREAMING, POLIS_CHAT_MAX_TOKENS: "20000", POLIS_CHAT_TEMPERATURE: "1"}, MODEL);
  assert.equal(JSON.parse(network.calls[0].options.body).max_tokens, 20000);
  assert.equal(JSON.parse(network.calls[0].options.body).temperature, 1);
  for (const value of ["0", "-1", "1.5", "NaN", "1000001"])
    assert.throws(() => gatewayConfig({...STREAMING, POLIS_CHAT_MAX_TOKENS: value}), errorIs("CONFIG_PARAMETER", false));
  for (const value of ["-1", "NaN", "3", "Infinity"])
    assert.throws(() => gatewayConfig({...STREAMING, POLIS_CHAT_TEMPERATURE: value}), errorIs("CONFIG_PARAMETER", false));
  assert.throws(() => gatewayConfig({...GENERIC, POLIS_CHAT_STREAM: "sometimes"}), errorIs("CONFIG_PARAMETER", false));
  assert.throws(() => gatewayConfig({...STREAMING, POLIS_CHAT_TIMEOUT_MS: "0"}), errorIs("CONFIG_PARAMETER", false));
});

test("model preflight is a GET, validates IDs, and is not an inference attempt", async () => {
  const network = fixture(() => new Response(JSON.stringify({data: [{id: MODEL}, {id: "other"}]}), {status: 200}));
  const result = await preflight(["api:" + MODEL, MODEL], {env: STREAMING, fetchImpl: network.fetchImpl});
  assert.deepEqual(result, {provider: "generic", models: [MODEL], availableModelCount: 2, checked: true});
  assert.equal(network.calls.length, 1); assert.equal(network.calls[0].url, "https://fixture.invalid/v1/models");
  assert.equal(network.calls[0].options.method, "GET"); assert.equal(network.calls[0].options.body, undefined);
  assert.equal(network.calls[0].options.redirect, "error");
});

test("unavailable model and malformed model list fail without response reflection", async () => {
  const absent = fixture(() => new Response(JSON.stringify({data: [{id: "fixture-secret-reflection"}]}), {status: 200}));
  await assert.rejects(preflight([MODEL], {env: STREAMING, fetchImpl: absent.fetchImpl}), errorIs("MODEL_UNAVAILABLE", false));
  const invalid = fixture(() => new Response(JSON.stringify({data: "fixture-secret-reflection"}), {status: 200}));
  await assert.rejects(preflight([MODEL], {env: STREAMING, fetchImpl: invalid.fetchImpl}), errorIs("GATEWAY_MODELS", false));
});

test("SSE preserves split UTF-8 content and ignores reasoning content", async () => {
  const text = event(chunk({role: "assistant", reasoning_content: '{"action":"forage"}'})) +
    event(chunk({reasoning: "fixture-secret-reflection", content: '{"act'})) +
    event(chunk({content: 'ion":"café"}'})) + event(chunk({}, "stop")) + event("[DONE]");
  const network = fixture(() => streaming(text, {oneByte: true}));
  const result = await choose(network.fetchImpl, STREAMING, MODEL, ["café", "forage"]);
  assert.equal(result.action, "café"); assert.equal(result.finishReason, "stop");
  assert(!JSON.stringify(result).includes("fixture-secret-reflection"));
});

test("SSE captures final token usage without exposing unknown string fields", async () => {
  const usage = {prompt_tokens: 20, completion_tokens: 8, total_tokens: 28,
    completion_tokens_details: {reasoning_tokens: 4, private_trace: "fixture-secret-reflection"}, secret: "fixture-secret-reflection"};
  const network = fixture(() => streaming(answerStream('{"action":"rest"}', event({choices: [], usage}))));
  const result = await choose(network.fetchImpl);
  assert.deepEqual(result.usage, {prompt_tokens: 20, completion_tokens: 8, total_tokens: 28, completion_tokens_details: {reasoning_tokens: 4}});
  assert(!JSON.stringify(result).includes("fixture-secret-reflection"));
});

test("streaming metadata-only empty-choice preamble is accepted without becoming content", async () => {
  const metadata = {id: "fixture-id", object: "chat.completion.chunk", created: 1, model: MODEL, choices: []};
  const network = fixture(() => streaming(event(metadata) + answerStream()));
  assert.equal((await choose(network.fetchImpl)).action, "rest");
  for (const invalid of [{choices: []}, {...metadata, object: "not-a-chunk"}, {...metadata, created: "fixture-secret-reflection"},
    {...metadata, content: "fixture-secret-reflection"}]) {
    const bad = fixture(() => streaming(event(invalid) + answerStream()));
    await assert.rejects(choose(bad.fetchImpl), errorIs("GATEWAY_STREAM_CHOICES", true));
  }
});

test("streaming GPT metadata preamble accepts its observed empty string ID", async () => {
  const metadata = {id: "", object: "chat.completion.chunk", created: 1796176472, model: MODEL, choices: []};
  const network = fixture(() => streaming(event(metadata) + event(chunk({content: ""})) + answerStream()));
  assert.equal((await choose(network.fetchImpl)).action, "rest");
  assert.equal(network.calls.length, 1);
  const invalid = fixture(() => streaming(event({...metadata, id: null}) + answerStream()));
  await assert.rejects(choose(invalid.fetchImpl), errorIs("GATEWAY_STREAM_CHOICES", true));
});

test("streaming inner DONE, empty heartbeat, repeated stop and outer DONE are accepted", async () => {
  const raw = answerStream() + event(chunk({content: ""})) + event(chunk({}, "stop")) +
    event({choices: [], usage: {prompt_tokens: 7, completion_tokens: 3, total_tokens: 10}}) + event("[DONE]");
  const network = fixture(() => streaming(raw, {oneByte: true}));
  const result = await choose(network.fetchImpl);
  assert.equal(result.action, "rest"); assert.equal(result.finishReason, "stop");
  assert.deepEqual(result.usage, {prompt_tokens: 7, completion_tokens: 3, total_tokens: 10});
  assert.equal(network.calls.length, 1);
});

test("streaming completion trailers cannot hide content, reasoning, tool calls or errors", async () => {
  for (const [trailer, code] of [
    [event(chunk({content: "fixture-secret-reflection"})), "GATEWAY_STREAM_EXTRA"],
    [event(chunk({reasoning_content: "fixture-secret-reflection"})), "GATEWAY_STREAM_EXTRA"],
    [event(chunk({tool_calls: [{id: "fixture-secret-reflection"}]})), "GATEWAY_ACTION"],
    [event({...chunk({content: ""}), extra: "fixture-secret-reflection"}), "GATEWAY_STREAM_EXTRA"],
    [event(chunk({}, "length")), "GATEWAY_STREAM_EXTRA"],
    [event({choices: [{index: 0, delta: "fixture-secret-reflection"}]}), "GATEWAY_STREAM_DELTA"],
    [event("{fixture-secret-reflection"), "GATEWAY_SSE_JSON"],
    ['event: error\ndata: {"message":"fixture-secret-reflection"}\n\n', "GATEWAY_STREAM_ERROR"],
  ]) {
    const network = fixture(() => streaming(answerStream() + trailer + event("[DONE]")));
    await assert.rejects(choose(network.fetchImpl), errorIs(code, true));
    assert.equal(network.calls.length, 1);
  }
  const late = fixture(() => streaming(event(chunk({content: '{"action":"rest"}'}, "stop")) +
    event(chunk({content: "fixture-secret-reflection"})) + event("[DONE]")));
  await assert.rejects(choose(late.fetchImpl), errorIs("GATEWAY_STREAM_EXTRA", true));
});

test("post-stop usage and heartbeat trailers cannot smuggle top-level content before DONE", async () => {
  for (const trailer of [
    {choices: [], usage: {total_tokens: 5}, content: '{"action":"forage"}'},
    {...chunk({content: ""}), content: "fixture-secret-reflection"},
    {...chunk({content: ""}), provider_specific_fields: "fixture-secret-reflection"},
  ]) {
    const raw = event(chunk({content: '{"action":"rest"}'}, "stop")) + event(trailer) + event("[DONE]");
    const network = fixture(() => streaming(raw));
    await assert.rejects(choose(network.fetchImpl), errorIs("GATEWAY_STREAM_EXTRA", true));
  }
});

test("streaming prefix thinking wrapper is discarded across arbitrary tag splits", async () => {
  const fragments = ["  <th", "ink>", 'fixture-secret-reflection {"action":"forage"}', "</th", 'ink>\n{"action":"rest"}'];
  const raw = fragments.map(text => event(chunk({content: text}))).join("") +
    event(chunk({}, "stop")) + event("[DONE]") + event(chunk({content: ""})) + event(chunk({}, "stop")) + event("[DONE]");
  const network = fixture(() => streaming(raw, {oneByte: true}));
  const result = await choose(network.fetchImpl);
  assert.equal(result.action, "rest"); assert(!JSON.stringify(result).includes("fixture-secret-reflection"));
});

test("streaming thinking wrapper cannot be unclosed, nested, repeated or embedded after an answer", async () => {
  for (const content of [
    '<think>fixture-secret-reflection {"action":"rest"}',
    '<think>fixture-secret-reflection <think>nested</think>{"action":"rest"}',
    '<think>first</think><think>fixture-secret-reflection</think>{"action":"rest"}',
    '</think>{"action":"rest"}',
    '{"action":"rest"}<think>fixture-secret-reflection</think>',
  ]) {
    const network = fixture(() => streaming(answerStream(content)));
    await assert.rejects(choose(network.fetchImpl), errorIs("GATEWAY_STREAM_REASONING", true));
  }
});

test("discarded thinking is separate from the bounded final action buffer", async () => {
  const raw = event(chunk({content: "<think>"})) + event(chunk({content: "x".repeat(70000)})) +
    answerStream('</think>{"action":"rest"}');
  const network = fixture(() => streaming(raw));
  assert.equal((await choose(network.fetchImpl)).action, "rest");
});

test("streaming native thinking metadata and mirrored tagged content preserve only the final answer", async () => {
  const native = text => ({...chunk({thinking_blocks: [{type: "thinking", thinking: "fixture-secret-reflection"}],
    provider_specific_fields: {reasoningContent: "fixture-secret-reflection"}, content: text}), provider_specific_fields: {}});
  const raw = event(native("<think>note")) + event(chunk({content: ""})) +
    event(native('fixture-secret-reflection {"action":"forage"}')) +
    event({...chunk({content: "</think>\n```json\n"}), provider_specific_fields: {}}) +
    event(chunk({content: '{"action":"rest"}\n```'})) + event(chunk({}, "stop")) +
    event({...chunk({role: "assistant", content: ""}), provider_specific_fields: {}}) + event({choices: [{index: 0, delta: {}}], usage: {total_tokens: 20}}) +
    event("[DONE]") + event(chunk({content: ""})) + event(chunk({}, "stop")) + event("[DONE]");
  const network = fixture(() => streaming(raw, {oneByte: true}));
  const result = await choose(network.fetchImpl, STREAMING, MODEL);
  assert.equal(result.action, "rest"); assert.equal(result.usage.total_tokens, 20);
  assert(!JSON.stringify(result).includes("fixture-secret-reflection"));
});

test("native reasoning content cannot become an action without a final-answer boundary", async () => {
  for (const delta of [
    {thinking_blocks: [{type: "thinking", thinking: '{"action":"rest"}'}], content: '{"action":"rest"}'},
    {thinking_blocks: {thinking: "fixture-secret-reflection"}, content: '{"action":"rest"}'},
    {thinking_blocks: [{type: "thinking", thinking: "fixture-secret-reflection"}], content: '<think>trace</think>{"action":"rest"}'},
  ]) {
    const network = fixture(() => streaming(event(chunk(delta)) + event(chunk({}, "stop")) + event("[DONE]")));
    await assert.rejects(choose(network.fetchImpl), errorIs("GATEWAY_STREAM_REASONING", true));
  }
});

test("only after a complete inner DONE can EOF close a redundant outer marker or empty trailer", async () => {
  for (const ending of ["data: [DONE]", "data: [DONE]\n", "data: " + JSON.stringify(chunk({content: ""})),
    "data: " + JSON.stringify(chunk({}, "stop")) + "\r\n"]) {
    const network = fixture(() => streaming(answerStream() + ending, {oneByte: true}));
    assert.equal((await choose(network.fetchImpl)).action, "rest");
  }
  const first = fixture(() => streaming(event(chunk({content: '{"action":"rest"}'}, "stop")) + "data: [DONE]"));
  await assert.rejects(choose(first.fetchImpl), errorIs("GATEWAY_TRUNCATED", true));
});

test("EOF tolerance rejects malformed or nonempty wrapper trailers", async () => {
  for (const [ending, code] of [["data: {fixture-secret-reflection", "GATEWAY_SSE_JSON"],
    ["data: " + JSON.stringify(chunk({content: "fixture-secret-reflection"})), "GATEWAY_STREAM_EXTRA"],
    ["data: " + JSON.stringify(chunk({tool_calls: [{}]})), "GATEWAY_ACTION"]]) {
    const network = fixture(() => streaming(answerStream() + ending));
    await assert.rejects(choose(network.fetchImpl), errorIs(code, true));
  }
});

test("SSE handles CRLF split across chunks, comments and multiline data", async () => {
  const raw = ': keepalive\r\n\r\nevent: message\r\ndata: {"choices":[\r\ndata: {"index":0,"delta":{"content":"{\\"action\\":\\"rest\\"}"},"finish_reason":"stop"}]}\r\n\r\n' + event("[DONE]", "\r\n");
  const network = fixture(() => streaming(raw, {oneByte: true}));
  assert.equal((await choose(network.fetchImpl)).action, "rest");
});

test("SSE handles lone-CR record endings", async () => {
  const raw = event(chunk({content: '{"action":"rest"}'}, "stop"), "\r") + event("[DONE]", "\r");
  const network = fixture(() => streaming(raw, {oneByte: true}));
  assert.equal((await choose(network.fetchImpl)).action, "rest");
});

test("SSE accepts a complete fenced JSON answer", async () => {
  const network = fixture(() => streaming(answerStream('```json\n{"action": "forage"}\n```')));
  assert.equal((await choose(network.fetchImpl)).action, "forage");
});

test("SSE missing DONE, missing finish reason, or unfinished event is rejected", async () => {
  for (const raw of [event(chunk({content: '{"action":"rest"}'}, "stop")),
    event(chunk({content: '{"action":"rest"}'})) + event("[DONE]"),
    event(chunk({content: '{"action":"rest"}'}, "stop")) + "data: [DONE]\n"]) {
    const network = fixture(() => streaming(raw));
    await assert.rejects(choose(network.fetchImpl), errorIs("GATEWAY_TRUNCATED", true));
    assert.equal(network.calls.length, 1);
  }
});

test("SSE malformed event, invalid choice, and late data fail safely", async () => {
  for (const [raw, code] of [[event("{fixture-secret-reflection") + event("[DONE]"), "GATEWAY_SSE_JSON"],
    [event({choices: [{index: 1, delta: {content: '{"action":"rest"}'}}]}) + event("[DONE]"), "GATEWAY_STREAM_CHOICES"],
    [answerStream() + event(chunk({content: "fixture-secret-reflection"})), "GATEWAY_STREAM_EXTRA"]]) {
    const network = fixture(() => streaming(raw));
    await assert.rejects(choose(network.fetchImpl), errorIs(code, true));
  }
});

test("SSE provider error events and reasoning-only streams never become actions", async () => {
  const error = fixture(() => streaming('event: error\ndata: {"message":"fixture-secret-reflection"}\n\n'));
  await assert.rejects(choose(error.fetchImpl), errorIs("GATEWAY_STREAM_ERROR", true));
  const reasoning = fixture(() => streaming(event(chunk({reasoning_content: '{"action":"rest"}'}, "stop")) + event("[DONE]")));
  await assert.rejects(choose(reasoning.fetchImpl), errorIs("GATEWAY_ACTION_JSON", true));
});

test("SSE token-limit finish reason is rejected even if JSON happens to be complete", async () => {
  const network = fixture(() => streaming(event(chunk({content: '{"action":"rest"}'}, "length")) + event("[DONE]")));
  await assert.rejects(choose(network.fetchImpl), errorIs("GATEWAY_INCOMPLETE", true));
});

test("invalid UTF-8 and interrupted stream fail without retries", async () => {
  const invalid = fixture(() => streaming("", {bytes: Uint8Array.of(0xc3, 0x28)}));
  await assert.rejects(choose(invalid.fetchImpl), errorIs("GATEWAY_UTF8", true));
  const truncated = fixture(() => streaming("", {bytes: Uint8Array.of(0xc3)}));
  await assert.rejects(choose(truncated.fetchImpl), errorIs("GATEWAY_UTF8", true));
  const interrupted = fixture(() => streaming(event(chunk({content: '{"action":"rest"}'})), {failAfter: true}));
  await assert.rejects(choose(interrupted.fetchImpl), errorIs("GATEWAY_BODY", true));
  assert.equal(interrupted.calls.length, 1);
});

test("streaming string-wrapped/nonstream response is rejected", async () => {
  const network = fixture(() => ordinary());
  await assert.rejects(choose(network.fetchImpl), errorIs("GATEWAY_STREAM_TYPE", true));
});

test("action parsing rejects extra fields, duplicate keys, trailing text and illegal choices", async () => {
  for (const [content, code] of [['{"action":"rest","extra":1}', "GATEWAY_ACTION_JSON"],
    ['{"action":"forage","action":"rest"}', "GATEWAY_ACTION_JSON"],
    ['{"action":"rest"} trailing fixture-secret-reflection', "GATEWAY_ACTION_JSON"],
    ['```json\n{"action":"rest"}\n```\nfixture-secret-reflection rationale', "GATEWAY_ACTION_JSON"],
    ['{"action":"steal"}', "GATEWAY_ACTION_ILLEGAL"],
    ['[{"action":"rest"}]', "GATEWAY_ACTION_JSON"], ['{"action":3}', "GATEWAY_ACTION_JSON"]]) {
    const network = fixture(() => streaming(answerStream(content)));
    await assert.rejects(choose(network.fetchImpl), errorIs(code, true));
  }
});

for (const status of [401, 403, 429, 500]) test("HTTP " + status + " is sanitized and never retried", async () => {
  const network = fixture(() => new Response("fixture-secret-reflection", {status, headers: {"Retry-After": "23"}}));
  await assert.rejects(choose(network.fetchImpl), error => {
    errorIs("GATEWAY_HTTP_" + status, true, status)(error);
    assert.equal(error.retryAfter, 23); return true;
  });
  assert.equal(network.calls.length, 1);
});

test("model-list HTTP rejection is not counted as an inference attempt", async () => {
  const network = fixture(() => new Response("fixture-secret-reflection", {status: 403}));
  await assert.rejects(preflight([MODEL], {env: STREAMING, fetchImpl: network.fetchImpl}), errorIs("GATEWAY_HTTP_403", false, 403));
});

test("redirect responses are refused for both POST and preflight GET", async () => {
  const network = fixture(() => new Response("fixture-secret-reflection", {status: 302, headers: {Location: "https://other.invalid/"}}));
  await assert.rejects(choose(network.fetchImpl), errorIs("GATEWAY_REDIRECT", true, 302));
  await assert.rejects(preflight([MODEL], {env: STREAMING, fetchImpl: network.fetchImpl}), errorIs("GATEWAY_REDIRECT", false, 302));
  assert(network.calls.every(call => call.options.redirect === "error"));
  assert(network.calls.every(call => new URL(call.url).hostname === "fixture.invalid"));
});

test("network and timeout failures expose no cause/body and are not retried", async () => {
  for (const name of ["TypeError", "AbortError", "TimeoutError"]) {
    const network = fixture(() => { const error = Error("fixture-secret-reflection"); error.name = name; throw error; });
    await assert.rejects(choose(network.fetchImpl), error => {
      errorIs(name === "TypeError" ? "GATEWAY_NETWORK" : "GATEWAY_TIMEOUT", true)(error);
      assert.equal(error.cause, undefined); return true;
    });
    assert.equal(network.calls.length, 1);
  }
});

test("generic nonstream gateway preserves bearer and strict schema compatibility", async () => {
  const network = fixture(() => ordinary('{"action":"forage"}', {usage: {prompt_tokens: 4, completion_tokens: 3, total_tokens: 7}}));
  const result = await choose(network.fetchImpl, GENERIC);
  assert.equal(result.provider, "generic"); assert.equal(result.action, "forage");
  assert.equal(result.finishReason, "stop"); assert.equal(result.usage.total_tokens, 7);
  const request = network.calls[0], body = JSON.parse(request.options.body);
  assert.equal(request.url, GENERIC.POLIS_CHAT_URL); assert.equal(request.options.headers.Authorization, "Bearer fixture-generic-key");
  assert.equal(request.options.headers.Cookie, undefined); assert.equal(body.stream, false);
  assert.equal(body.response_format.json_schema.strict, true);
  assert.deepEqual(body.response_format.json_schema.schema.properties.action.enum, LEGAL);
});

test("generic unauthenticated loopback gateway and absent finish/usage remain compatible", async () => {
  const env = {POLIS_CHAT_URL: "http://127.0.0.1:8999/v1/chat/completions"};
  const config = gatewayConfig(env);
  assert.equal(config.hasApiKey, false);
  const network = fixture(() => new Response(JSON.stringify({choices: [{message: {content: '{"action":"rest"}'}}]}), {status: 200}));
  const result = await choose(network.fetchImpl, env);
  assert.equal(result.action, "rest"); assert.equal(result.usage, null); assert.equal(result.finishReason, null);
  assert.equal(network.calls[0].options.headers.Authorization, undefined);
});

test("generic model list derives its endpoint and retains private routing only in requests", async () => {
  const env = {...GENERIC, POLIS_CHAT_URL: GENERIC.POLIS_CHAT_URL + "?route=fixture-private"};
  const network = fixture(() => new Response(JSON.stringify({models: [{id: "generic-model"}]}), {status: 200}));
  await preflight(["generic-model"], {env, fetchImpl: network.fetchImpl});
  assert.equal(network.calls[0].url, "https://fixture.invalid/v1/models?route=fixture-private");
  assert(!JSON.stringify(gatewayConfig(env)).includes("fixture-private"));
});

test("invalid action inputs fail before any POST", async () => {
  const network = fixture(() => { throw Error("not reachable"); });
  await assert.rejects(choose(network.fetchImpl, STREAMING, MODEL, []), errorIs("INPUT_LEGAL", false));
  await assert.rejects(choose(network.fetchImpl, STREAMING, MODEL, ["rest", "rest"]), errorIs("INPUT_LEGAL", false));
  const cycle = {}; cycle.self = cycle;
  await assert.rejects(chooseAction(MODEL, cycle, LEGAL, INSTRUCTIONS, {env: STREAMING, fetchImpl: network.fetchImpl}), errorIs("INPUT_OBSERVATION", false));
  await assert.rejects(chooseAction(MODEL, {toJSON() { return undefined; }}, LEGAL, INSTRUCTIONS, {env: STREAMING, fetchImpl: network.fetchImpl}), errorIs("INPUT_OBSERVATION", false));
  assert.equal(network.calls.length, 0);
});

test("oversized or excessively multiline SSE events have bounded rejection", async () => {
  for (const raw of ["data: " + "x".repeat(1024 * 1024 + 1), "data:\n".repeat(8193) + "\n"])
  {
    const network = fixture(() => new Response(raw, {status: 200, headers: {"Content-Type": "text/event-stream"}}));
    await assert.rejects(choose(network.fetchImpl), errorIs("GATEWAY_BODY_LIMIT", true));
    assert.equal(network.calls.length, 1);
  }
});

test("invalid usage values and explicit refusal are rejected safely", async () => {
  const usage = fixture(() => ordinary('{"action":"rest"}', {usage: {total_tokens: -1}}));
  await assert.rejects(choose(usage.fetchImpl, GENERIC), errorIs("GATEWAY_USAGE", true));
  const refusal = fixture(() => new Response(JSON.stringify({choices: [{message: {content: '{"action":"rest"}', refusal: "fixture-secret-reflection"}}]}), {status: 200}));
  await assert.rejects(choose(refusal.fetchImpl, GENERIC), errorIs("GATEWAY_ACTION", true));
});
