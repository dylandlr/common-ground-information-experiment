"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const P = require("./engine");
const R = require("./replay");
const args = process.argv.slice(2);
const flags = new Map();
const booleanFlags = new Set(["resume", "preflight", "check-provider", "help"]);
const valueFlags = new Set(["out", "models", "residents", "seed", "days", "shifts", "economy", "scenario", "development", "planning", "max-calls", "gguf", "gguf-dir", "threads"]);
class RunnerError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
function fail(code, message) { throw new RunnerError(code, message); }
function parseArgs() {
  for (let i = 0; i < args.length; i++) {
    if (!args[i].startsWith("--")) fail("ARGUMENT", "Expected a named --option.");
    const name = args[i].slice(2);
    if (!booleanFlags.has(name) && !valueFlags.has(name)) fail("ARGUMENT", "Unknown runner option.");
    if (flags.has(name)) fail("ARGUMENT", "Duplicate runner option.");
    if (booleanFlags.has(name)) flags.set(name, true);
    else {
      if (i + 1 >= args.length || args[i + 1].startsWith("--")) fail("ARGUMENT", "Missing value for --" + name + ".");
      flags.set(name, args[++i]);
    }
  }
}
function opt(name, fallback) { return flags.has(name) ? flags.get(name) : fallback; }
const digest = value => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
const bytesHash = value => crypto.createHash("sha256").update(value).digest("hex");
const clone = value => JSON.parse(JSON.stringify(value));
function integer(value, label, low, high = Number.MAX_SAFE_INTEGER) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < low || n > high) fail("CONFIGURATION", label + " must be an integer from " + low + " to " + high + ".");
  return n;
}
function modelName(value, input = false) {
  if (input && value === "baseline") return null;
  if (value === null && !input) return null;
  if (typeof value !== "string" || !value.length || value.length > 160 || value === "baseline" || value !== value.trim()
      || !/^[A-Za-z0-9][A-Za-z0-9_.:/@+ \-]*$/.test(value)) fail("MODELS", "Invalid model slot; use baseline or a nonempty model name.");
  for (const prefix of ["api:", "gguf:"]) if (value.startsWith(prefix)) {
    const name = value.slice(prefix.length);
    if (!name.length || name !== name.trim()) fail("MODELS", "A model prefix requires an unpadded, nonempty model name.");
  }
  if (value.startsWith("gguf:") && path.basename(value.slice(5)) !== value.slice(5)) fail("MODELS", "The gguf model slot must name a filename, with its directory supplied separately.");
  return value;
}
function parseModels(value) {
  const parts = String(value).split(",");
  if (parts.length !== 4) fail("MODELS", "--models requires exactly four comma-separated model slots.");
  return parts.map(x => modelName(x, true));
}
function savedModels(value) {
  if (!Array.isArray(value) || value.length !== 4) fail("MODELS", "Replay must contain exactly four model slots.");
  return value.map(x => modelName(x));
}
function readJSON(file, label) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (_) { fail("INVALID_JSON", label + " JSON is missing or invalid."); }
}
function atomicWrite(file, value) {
  const tmp = file + ".tmp-" + process.pid + "-" + crypto.randomUUID();
  let fd, owned = false;
  try {
    fd = fs.openSync(tmp, "wx", 0o600); owned = true;
    fs.writeFileSync(fd, JSON.stringify(value) + "\n"); fs.fsyncSync(fd);
    fs.closeSync(fd); fd = undefined;
    fs.renameSync(tmp, file); owned = false;
    // File data is fsynced above. Windows does not support opening a directory
    // as a normal read handle for directory fsync; atomic rename is retained.
    if (process.platform !== "win32") {
      let dir;
      try { dir = fs.openSync(path.dirname(file), "r"); fs.fsyncSync(dir); }
      catch (e) { if (!["EINVAL", "ENOTSUP", "EBADF"].includes(e.code)) throw e; }
      finally { if (dir !== undefined) fs.closeSync(dir); }
    }
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    if (owned) { try { fs.unlinkSync(tmp); } catch (_) {} }
  }
}
function acquireLock(file) {
  const lockFile = file + ".lock", token = crypto.randomUUID();
  let fd;
  try { fd = fs.openSync(lockFile, "wx", 0o600); }
  catch (e) {
    if (e.code === "EEXIST") fail("LOCKED", "Output lock already exists. Another writer or an interrupted run must be reviewed; locks are never stolen based on PID visibility.");
    fail("LOCK_IO", "Cannot create the exclusive output lock; check the output directory.");
  }
  const identity = fs.fstatSync(fd);
  try { fs.writeFileSync(fd, JSON.stringify({schema: "common-ground-run-lock/1", token, pid: process.pid, startedAt: new Date().toISOString()})); fs.fsyncSync(fd); }
  catch (e) { fs.closeSync(fd); fs.unlinkSync(lockFile); throw e; }
  fs.closeSync(fd);
  return () => {
    try {
      const now = fs.lstatSync(lockFile);
      if (now.dev === identity.dev && now.ino === identity.ino && readJSON(lockFile, "Lock").token === token) fs.unlinkSync(lockFile);
    } catch (_) { /* Never remove a replacement or unrecognized lock. */ }
  };
}
function sources() {
  return Object.fromEntries(["engine.js", "growth.js", "replay.js", "run.cjs", "llm/gateway.cjs"].map(name => {
    const file = path.join(__dirname, name);
    return [name, fs.existsSync(file) ? bytesHash(fs.readFileSync(file)) : null];
  }));
}
function headerIdentity(r) {
  return {format: r.format, seed: r.seed, n: r.n, scenario: r.scenario, planning: r.planning ?? null,
    development: r.development ?? null, models: r.models};
}
function prefixHash(r, ticks = r.ticks) {
  return digest({header: headerIdentity(r), ticks, frames: r.models.some(Boolean) ? r.frames.slice(0, ticks) : []});
}
function stateHash(s) { const {days, ...rest} = s; return digest(rest); }
function reconstruct(r, ticks = r.ticks) {
  try {
    const tape = {...r, ticks, frames: r.models.some(Boolean) ? r.frames.slice(0, ticks) : []};
    const s = R.validate(tape);
    while (s.tick < ticks) if (!R.advance(s, tape)) throw Error();
    return s;
  } catch (_) { fail("REPLAY", "Replay header or completed action prefix is invalid."); }
}
function usageNumbers(value) {
  const out = {};
  for (const key of ["prompt_tokens", "completion_tokens", "total_tokens", "input_tokens", "output_tokens", "reasoning_tokens", "cached_tokens"])
    if (Number.isSafeInteger(value?.[key]) && value[key] >= 0) out[key] = value[key];
  return out;
}
function emptyAccounting() { return {modelAttempts: 0, modelSuccesses: 0, modelFailures: 0, unknownInFlightCalls: 0, usage: {}}; }
function validAccounting(a) {
  if (!a || typeof a !== "object" || ["modelAttempts", "modelSuccesses", "modelFailures", "unknownInFlightCalls"].some(k => !Number.isSafeInteger(a[k]) || a[k] < 0)
      || a.modelAttempts !== a.modelSuccesses + a.modelFailures || digest(a.usage) !== digest(usageNumbers(a.usage))) fail("JOURNAL", "Invalid replay/journal accounting.");
}
function addAttempt(a, event) {
  if (event.outcome === "success" || event.outcome === "failure") {
    a.modelAttempts++; a[event.outcome === "success" ? "modelSuccesses" : "modelFailures"]++;
  } else if (event.outcome === "unknown") a.unknownInFlightCalls++;
  else if (event.outcome !== "not-attempted") fail("JOURNAL", "Invalid journal attempt outcome.");
  if (event.outcome === "success") for (const [key, count] of Object.entries(usageNumbers(event.usage))) a.usage[key] = (a.usage[key] || 0) + count;
  validAccounting(a);
}
function runnerMetadata(r, sourceHashes) {
  if (r.runner !== undefined) {
    if (r.runner.schema !== "common-ground-llm-runner/1" || typeof r.runner.runId !== "string"
        || r.runner.headerHash !== digest(headerIdentity(r)) || digest(r.runner.sourceHashes) !== digest(sourceHashes))
      fail("SOURCE_IDENTITY", "Replay runner/header/source identity mismatch; restore the recorded source before resuming.");
    validAccounting(r.runner.accounting);
    return;
  }
  r.runner = {schema: "common-ground-llm-runner/1", runId: crypto.randomUUID(), headerHash: digest(headerIdentity(r)),
    sourceHashes, accounting: emptyAccounting(), networkSemantics: "Successful choices are durably reused. A server call interrupted before its response is durably recorded may have executed remotely; exactly-once remote execution or billing is not guaranteed."};
}
function describeChoice(s, t, a, c, model, index) {
  return {index, town: t.k, resident: a.id, model, observationHash: digest(observation(s, t, a, c)), legalHash: digest(c.legal)};
}
function sameDescriptor(a, b) {
  return a && ["index", "town", "resident", "model", "observationHash", "legalHash"].every(k => a[k] === b[k]);
}
function checkChoice(entry, descriptor, c, s, t, a) {
  if (!sameDescriptor(entry, descriptor) || typeof entry.action !== "string" || !c.legal.includes(entry.action)
      || R.keys.indexOf(entry.action) < 0 || (!descriptor.model && entry.action !== P.choose(s, t, a, c)))
    fail("JOURNAL", "Partial-shift journal choice/order/observation/legal-action mismatch.");
}
function inspectJournal(r, j, sourceHashes) {
  if (!j || j.schema !== "common-ground-partial-shift/1" || !r.models.some(Boolean)
      || j.runId !== r.runner.runId || j.headerHash !== digest(headerIdentity(r))
      || digest(j.sourceHashes) !== digest(sourceHashes) || !Number.isSafeInteger(j.baseTick) || j.baseTick < 0
      || j.shift !== j.baseTick + 1 || ![j.baseTick, j.shift].includes(r.ticks)
      || j.prefixHash !== prefixHash(r, j.baseTick) || !["collecting", "ready-to-commit"].includes(j.phase)
      || !Array.isArray(j.choices) || !Array.isArray(j.attempts) || j.choices.length > 4 * r.n)
    fail("JOURNAL", "Invalid, corrupt, or cross-run partial-shift journal identity.");
  validAccounting(j.baseAccounting); validAccounting(j.accounting);
  const accounting = clone(j.baseAccounting), successful = new Map();
  for (const [i, event] of j.attempts.entries()) {
    if (!event || !Number.isSafeInteger(event.index) || event.index < 0 || event.index > j.choices.length
        || ![0, 1, 2, 3].includes(event.town) || event.model !== r.models[event.town] || !event.model
        || !Number.isInteger(event.resident) || event.resident < 0 || event.resident >= r.n
        || !/^[a-f0-9]{64}$/.test(event.observationHash || "") || !/^[a-f0-9]{64}$/.test(event.legalHash || "")
        || digest(event.usage) !== digest(usageNumbers(event.usage))) fail("JOURNAL", "Invalid partial-shift attempt record.");
    addAttempt(accounting, event);
    if (event.outcome === "success") {
      if (successful.has(event.index) || j.choices[event.index]?.attemptIndex !== i || !sameDescriptor(event, j.choices[event.index]))
        fail("JOURNAL", "Journal successful-attempt accounting does not match saved choices.");
      successful.set(event.index, i);
    }
  }
  if (digest(accounting) !== digest(j.accounting)) fail("JOURNAL", "Journal attempt totals do not reconcile.");
  const stale = r.ticks === j.shift;
  if (digest(r.runner.accounting) !== digest(stale ? j.accounting : j.baseAccounting)) fail("JOURNAL", "Journal and completed replay accounting disagree.");
  const s = reconstruct(r, j.baseTick);
  if (j.baseStateHash !== stateHash(s) || !P.start(s)) fail("JOURNAL", "Journal completed-prefix state mismatch.");
  const frame = r.models.map(m => m ? [] : null);
  let index = 0, next = null;
  const descriptors = new Map();
  outer: for (const t of s.towns) for (const a of P.order(s, t)) {
    const c = P.context(s, t, a), descriptor = describeChoice(s, t, a, c, r.models[t.k], index);
    descriptors.set(index, descriptor);
    if (index === j.choices.length) { next = descriptor; break outer; }
    const choice = j.choices[index]; checkChoice(choice, descriptor, c, s, t, a);
    if (descriptor.model && !successful.has(index)) fail("JOURNAL", "Journal model choice has no successful attempt.");
    if (!descriptor.model && choice.attemptIndex !== undefined) fail("JOURNAL", "Baseline choice has model-attempt metadata.");
    if (descriptor.model) frame[t.k].push(R.keys.indexOf(choice.action));
    P.act(s, t, a, c, choice.action); index++;
  }
  if (j.attempts.some(event => !sameDescriptor(event, descriptors.get(event.index))))
    fail("JOURNAL", "Journal attempt observation/order identity mismatch.");
  if (index !== j.choices.length || (j.inFlight !== null && (!next?.model || !sameDescriptor(j.inFlight, next))))
    fail("JOURNAL", "Journal has excess choices or an invalid in-flight request marker.");
  if (next) {
    if (stale || j.phase !== "collecting") fail("JOURNAL", "Journal claims a completed shift with missing choices.");
  } else {
    if (j.inFlight !== null) fail("JOURNAL", "Completed journal retains an in-flight request.");
    P.finish(s);
    if (j.phase === "ready-to-commit" && (digest(j.frame) !== digest(frame) || j.finalStateHash !== stateHash(s)))
      fail("JOURNAL", "Journal completed-frame state mismatch.");
    if (stale && (j.phase !== "ready-to-commit" || digest(r.frames[j.baseTick]) !== digest(frame)
        || stateHash(reconstruct(r)) !== stateHash(s))) fail("JOURNAL", "Stale journal does not match the atomically committed replay frame.");
  }
  return {stale};
}
function newJournal(r, s, sourceHashes) {
  return {schema: "common-ground-partial-shift/1", runId: r.runner.runId, headerHash: digest(headerIdentity(r)),
    sourceHashes, baseTick: r.ticks, shift: r.ticks + 1, prefixHash: prefixHash(r), baseStateHash: stateHash(s),
    baseAccounting: clone(r.runner.accounting), accounting: clone(r.runner.accounting), phase: "collecting", choices: [], attempts: [], inFlight: null};
}
function safeCode(error) { return typeof error?.code === "string" && /^[A-Z0-9_\-]{1,60}$/i.test(error.code) ? error.code : "PROVIDER_FAILURE"; }
function safeStatus(error) { return Number.isInteger(error?.status) && error.status >= 100 && error.status <= 599 ? error.status : null; }
function observation(s, t, a, c) {
  const partner = (x) =>
    x
      ? {
          name: x.name,
          food: x.food,
          health: x.hp,
          wood: x.wood,
          credits: x.cash,
        }
      : null;
  return {
    day: Math.ceil(s.tick / 3),
    weather: s.weather,
    resident: a.name,
    energy: a.energy,
    health: a.hp,
    food: a.food,
    credits: a.cash,
    timber: a.wood,
    skill: a.skill,
    trust: +a.trust.toFixed(2),
    owes: a.debt === null ? null : t.people[a.debt].name,
    theftAlert: a.alertUntil > s.tick,
    buildingInvitation: a.workUntil > s.tick,
    foodRequest: a.requestUntil > s.tick,
    last: a.last,
    recent: a.memory.slice(-3).map((e) => e.msg),
    town: {
      pantry: t.store,
      market: t.stock,
      ripe: t.ripe,
      damage: t.damage,
      law: P.lawNames[t.law],
      ballot: t.proposal ? P.lawNames[t.proposal.law] : null,
    },
    neighbors: {
      hungry: partner(c.hungry),
      patient: partner(c.sick),
      trader: partner(c.trader),
    },
    ...(s.version >= 2
      ? {
          exchange: {
            openOrders: t.orders.length,
            yourOrder: c.ownOrder || null,
            availableDelivery: c.delivery || null,
            payment: 3,
            quantity: 2,
          },
        }
      : {}),
    ...(s.version === 3 ? { development: P.G.insights(s, t, a, c) } : {}),
    available: c.legal.map(
      (k) =>
        k +
        " = " +
        (P.ACTIONS[k] || P.CONTRACT_ACTIONS[k] || P.G.actions[k])[1],
    ),
  };
}
const instructions =
  "You control one town resident. Choose one available action. Energy, food and health sustain life. Other residents pursue their own aims. You may cooperate, trade or deliberate. Theft counts as crime. Return only JSON with an action field.";

function localConfig(models) {
  integer(opt("threads", 4), "--threads", 1, 4096);
  for (const m of new Set(models.filter(Boolean))) {
    if (m.startsWith("api:")) continue;
    if (m.startsWith("gguf:")) {
      const file = opt("gguf", null) || path.join(opt("gguf-dir", "."), m.slice(5));
      if (!fs.existsSync(file) || !fs.statSync(file).isFile() || path.basename(file) !== m.slice(5))
        fail("GGUF_CONFIG", "--gguf or --gguf-dir must identify the GGUF filename named in --models.");
    } else {
      let url;
      try { url = new URL(process.env.OLLAMA_HOST || "http://127.0.0.1:11434"); } catch (_) { fail("OLLAMA_CONFIG", "Invalid OLLAMA_HOST URL."); }
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) fail("OLLAMA_CONFIG", "OLLAMA_HOST must be an HTTP(S) URL without embedded credentials.");
    }
  }
}
function getGateway() {
  try { return require("./llm/gateway.cjs"); }
  catch (_) { fail("GATEWAY_CONFIG", "The LLM gateway module is unavailable."); }
}
function apiConfig(models) {
  if (!models.some(m => m?.startsWith("api:"))) return null;
  try { return getGateway().validateModels(models.filter(m => m?.startsWith("api:")), {env: process.env}).config; }
  catch (e) { fail(safeCode(e), "Provider configuration is invalid; check the configured endpoint and credentials."); }
}
async function ollama(model, prompt, legal, seed) {
  const started = Date.now();
  try {
    const response = await fetch(new URL("/api/chat", process.env.OLLAMA_HOST || "http://127.0.0.1:11434"), {
      method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify({model, stream: false,
        format: {type: "object", properties: {action: {type: "string", enum: legal}}, required: ["action"], additionalProperties: false},
        options: {temperature: 0.3, seed: seed % 2147483647, num_predict: 128},
        messages: [{role: "system", content: instructions}, {role: "user", content: JSON.stringify(prompt)}]}),
      signal: AbortSignal.timeout(180000),
    });
    if (!response.ok) { const error = new Error(); error.status = response.status; throw error; }
    const body = await response.json();
    return {action: JSON.parse(body.message.content).action, provider: "ollama", finishReason: body.done_reason,
      usage: {prompt_tokens: body.prompt_eval_count, completion_tokens: body.eval_count}, latencyMs: Date.now() - started};
  } catch (e) { e.requestAttempted = true; throw e; }
}
async function gguf(path) {
  const { getLlama, LlamaChatSession } = await import("node-llama-cpp");
  const llama = await getLlama({ gpu: false }),
    model = await llama.loadModel({ modelPath: path }),
    ctx = await model.createContext({
      contextSize: 2048,
      threads: Math.max(
        1,
        Math.min(
          Number(opt("threads", 4)),
          require("node:os").availableParallelism(),
        ),
      ),
    });
  const seq = ctx.getSequence(),
    grammars = new Map();
  return async (prompt, legal, seed) => {
    await seq.clearHistory();
    const chat = new LlamaChatSession({
      contextSequence: seq,
      systemPrompt: instructions,
    });
    const key = legal.join("|");
    if (!grammars.has(key))
      grammars.set(
        key,
        await llama.createGrammarForJsonSchema({
          type: "object",
          properties: { action: { enum: legal } },
          required: ["action"],
          additionalProperties: false,
        }),
      );
    let attempted = false;
    try {
      attempted = true;
      return JSON.parse(
        await chat.prompt(JSON.stringify(prompt), {
          grammar: grammars.get(key),
          maxTokens: 32,
          temperature: 0.3,
          seed,
        }),
      ).action;
    } catch (e) {
      e.requestAttempted = attempted;
      throw e;
    } finally {
      chat.dispose();
    }
  };
}

async function main() {
  parseArgs();
  if (opt("help", false)) {
    console.log("node run.cjs --models SLOT,SLOT,SLOT,SLOT [--residents 2..256] [--days 1..365] [--shifts ABSOLUTE] [--max-calls 48] [--resume] [--preflight [--check-provider]] [--out replay.json]");
    return;
  }
  if (opt("check-provider", false) && !opt("preflight", false)) fail("CONFIGURATION", "--check-provider is available only with --preflight.");
  const file = path.resolve(opt("out", "replay.json")), pendingFile = file + ".pending.json", resume = opt("resume", false);
  const explicitModels = flags.has("models") ? parseModels(opt("models")) : null;
  let r, requestedResidents, models, originalTapeBytes = null, originalJournalBytes = null;
  if (resume) {
    try { originalTapeBytes = fs.readFileSync(file); } catch (_) { fail("REPLAY", "Cannot read the replay selected for --resume."); }
    try { r = JSON.parse(originalTapeBytes); } catch (_) { fail("REPLAY", "Replay JSON is invalid."); }
    models = savedModels(r.models);
    integer(r.n, "Recorded resident population", 2, 256);
    if (models.some(Boolean) && r.n > 4) fail("LEGACY_POPULATION", "This legacy LLM replay exceeds four residents per town. It is unchanged; start a new capped run rather than shrinking its tape.");
    if (explicitModels && digest(explicitModels) !== digest(models)) fail("MODEL_CONFLICT", "Explicit --models conflicts with the saved model slots.");
    if (flags.has("residents") && integer(opt("residents"), "--residents population", 2, 256) !== r.n)
      fail("POPULATION_CONFLICT", "Explicit --residents conflicts with the saved population.");
    requestedResidents = r.n;
    for (const [flag, value] of [["seed", r.seed], ["scenario", r.scenario], ["planning", r.planning || "standard"], ["development", r.development || "full"], ["economy", r.format === "common-ground/3" ? "growth" : r.format === "common-ground/2" ? "contracts" : "classic"]])
      if (flags.has(flag) && (flag === "seed" ? integer(opt(flag), "--seed", 0, 4294967295) : opt(flag)) !== value)
        fail("HEADER_CONFLICT", "Explicit --" + flag + " conflicts with the saved replay header.");
  } else {
    models = explicitModels || parseModels("baseline,baseline,baseline,baseline");
    requestedResidents = integer(opt("residents", models.some(Boolean) ? 4 : 10), "--residents population", 2, 256);
    if (fs.existsSync(file)) fail("OUTPUT_EXISTS", "Output already exists; choose another --out or use --resume.");
    if (fs.existsSync(pendingFile)) fail("JOURNAL", "An existing partial-shift journal cannot be overwritten by a new run.");
  }
  const hasModels = models.some(Boolean), effectiveResidents = hasModels ? Math.min(4, requestedResidents) : requestedResidents;
  const maxCalls = integer(opt("max-calls", hasModels ? 48 : 0), "--max-calls budget", 0);
  const days = integer(opt("days", resume ? r.days : 15), "--days", resume ? r.days : 1, 365);
  const limit = integer(opt("shifts", days * 3), "--shifts", 0), goal = Math.min(days * 3, limit);
  const seed = resume ? r.seed : integer(opt("seed", 42), "--seed", 0, 4294967295);
  const economy = resume ? null : opt("economy", "classic"), scenario = resume ? r.scenario : opt("scenario", "Seasonal");
  if (!resume && !["classic", "contracts", "growth"].includes(economy)) fail("CONFIGURATION", "Unknown --economy.");
  if (!["Seasonal", "Lean season"].includes(scenario)) fail("CONFIGURATION", "Unknown --scenario.");
  if (!resume && !["standard", "reserves"].includes(opt("planning", "standard"))) fail("CONFIGURATION", "Unknown --planning.");
  if (!resume && !P.G.modes.includes(opt("development", "full"))) fail("CONFIGURATION", "Unknown --development.");
  localConfig(models);
  const configuredProvider = apiConfig(models);
  if (hasModels) console.log("Resident population: requested " + requestedResidents + ", effective " + effectiveResidents + " per town (LLM cap: 4).");
  if (opt("preflight", false)) {
    const provider = configuredProvider;
    if (resume) {
      const hashes = sources(); runnerMetadata(r, hashes); reconstruct(r);
      if (!fs.existsSync(pendingFile) && r.runner.pendingAccounting !== undefined)
        fail("JOURNAL", "Replay records pending model work but the partial-shift journal is missing; restore that journal before resuming.");
      if (fs.existsSync(pendingFile)) inspectJournal(r, readJSON(pendingFile, "Partial-shift journal"), hashes);
    }
    let checked = null;
    if (opt("check-provider", false) && models.some(m => m?.startsWith("api:"))) {
      try { checked = await getGateway().preflight(models.filter(m => m?.startsWith("api:")), {env: process.env}); }
      catch (e) { fail(safeCode(e), "Provider preflight failed" + (safeStatus(e) ? " (HTTP " + safeStatus(e) + ")" : "") + "."); }
    }
    console.log(JSON.stringify({status: "preflight-ok", networkCheckRequested: !!opt("check-provider", false), provider: provider?.provider ?? null,
      providerChecked: !!checked, requestedResidents, effectiveResidents, modelSlots: models, maxCalls, days, goalShifts: goal}));
    return;
  }
  if (!fs.existsSync(path.dirname(file)) || !fs.statSync(path.dirname(file)).isDirectory()) fail("OUTPUT_DIRECTORY", "The output directory must already exist.");
  if (resume && fs.existsSync(pendingFile)) originalJournalBytes = fs.readFileSync(pendingFile);
  const release = acquireLock(file);
  let s, journal = null, mutableStarted = false;
  const invocation = {startedAt: new Date().toISOString(), maxCalls, modelAttempts: 0, modelSuccesses: 0, modelFailures: 0};
  let sourceHashes;
  const providers = new Map();
  const publishStatus = (status, error = null) => {
    r.status = status;
    r.runner.lastInvocation = {...invocation, finishedAt: new Date().toISOString(), status};
    if (journal) r.runner.pendingAccounting = clone(journal.accounting); else delete r.runner.pendingAccounting;
    if (error) r.runner.lastError = {code: safeCode(error), httpStatus: safeStatus(error)}; else delete r.runner.lastError;
    atomicWrite(file, r);
    console.log(JSON.stringify({status, completedShifts: r.ticks, goalShifts: goal, maxCalls, modelAttempts: invocation.modelAttempts,
      modelSuccesses: invocation.modelSuccesses, modelFailures: invocation.modelFailures,
      knownTotalModelAttempts: (journal?.accounting || r.runner.accounting).modelAttempts,
      unknownInFlightCalls: (journal?.accounting || r.runner.accounting).unknownInFlightCalls, pendingShift: journal?.shift ?? null}));
  };
  try {
    sourceHashes = sources();
    if (resume) {
      if (!fs.readFileSync(file).equals(originalTapeBytes)) fail("CONCURRENT_CHANGE", "Replay changed before the exclusive lock was acquired.");
      const currentJournal = fs.existsSync(pendingFile) ? fs.readFileSync(pendingFile) : null;
      if (!currentJournal && r.runner?.pendingAccounting !== undefined)
        fail("JOURNAL", "Replay records pending model work but the partial-shift journal is missing; restore that journal before resuming.");
      if ((currentJournal === null) !== (originalJournalBytes === null) || (currentJournal && !currentJournal.equals(originalJournalBytes)))
        fail("CONCURRENT_CHANGE", "Partial-shift journal changed before the exclusive lock was acquired.");
      if (currentJournal && r.runner === undefined) fail("JOURNAL", "An unbound partial-shift journal cannot be attached to a legacy replay.");
      runnerMetadata(r, sourceHashes); s = reconstruct(r);
      if (r.summary !== undefined && digest(r.summary) !== digest(s.towns.map(P.stats))) fail("REPLAY", "Saved summary does not match the completed replay prefix.");
      r.summary = s.towns.map(P.stats);
      if (currentJournal) {
        try { journal = JSON.parse(currentJournal); } catch (_) { fail("JOURNAL", "Partial-shift journal JSON is invalid."); }
        const inspection = inspectJournal(r, journal, sourceHashes);
        if (inspection.stale) { fs.unlinkSync(pendingFile); journal = null; }
      }
      r.days = days; s.days = days;
    } else {
      if (fs.existsSync(file) || fs.existsSync(pendingFile)) fail("CONCURRENT_CHANGE", "Output or journal appeared before the exclusive lock was acquired.");
      s = P.create(seed, effectiveResidents, days, economy === "growth" ? 3 : economy === "contracts" ? 2 : 1);
      s.scenario = scenario;
      if (s.version >= 2) s.planning = opt("planning", "standard");
      if (s.version === 3) s.development = opt("development", "full");
      r = R.header(s, models); r.summary = s.towns.map(P.stats); runnerMetadata(r, sourceHashes);
      r.runner.requestedResidents = requestedResidents; r.runner.effectiveResidents = effectiveResidents;
    }
    mutableStarted = true;
    publishStatus("running");
    if (journal?.inFlight) {
      const unknown = {...journal.inFlight, outcome: "unknown", usage: {}};
      journal.attempts.push(unknown); addAttempt(journal.accounting, unknown); journal.inFlight = null;
      atomicWrite(pendingFile, journal);
      console.log("An earlier provider request has an unknown in-flight outcome. It may have executed remotely without a durable choice; resuming can repeat that request, and remote billing is not exactly-once.");
    }
    async function choose(model, obs, legal, seedForChoice) {
      if (model.startsWith("api:")) return getGateway().chooseAction(model.slice(4), obs, legal, instructions, {env: process.env});
      if (!model.startsWith("gguf:")) return ollama(model, obs, legal, seedForChoice);
      if (!providers.has(model)) {
        const filename = opt("gguf", null) || path.join(opt("gguf-dir", "."), model.slice(5));
        try { providers.set(model, await gguf(filename)); }
        catch (_) { const e = new RunnerError("GGUF_INIT", "Local model initialization failed."); e.requestAttempted = false; throw e; }
      }
      const started = Date.now();
      const action = await providers.get(model)(obs, legal, seedForChoice);
      return {action, usage: {}, provider: "gguf", finishReason: null, latencyMs: Date.now() - started};
    }
    while (s.tick < goal) {
      if (!hasModels) {
        P.step(s); r.ticks = s.tick; r.summary = s.towns.map(P.stats); publishStatus("running");
        if (s.tick % 3 === 0) console.log("Completed shift " + s.tick + " / " + goal);
        continue;
      }
      if (!journal) { journal = newJournal(r, s, sourceHashes); atomicWrite(pendingFile, journal); }
      P.start(s);
      const frame = r.models.map(m => m ? [] : null);
      let index = 0;
      for (const t of s.towns) for (const a of P.order(s, t)) {
        const c = P.context(s, t, a), model = r.models[t.k], descriptor = describeChoice(s, t, a, c, model, index);
        let action;
        if (index < journal.choices.length) {
          const choice = journal.choices[index]; checkChoice(choice, descriptor, c, s, t, a); action = choice.action;
        } else if (!model) {
          action = P.choose(s, t, a, c);
          journal.choices.push({...descriptor, action}); atomicWrite(pendingFile, journal);
        } else {
          if (invocation.modelAttempts >= maxCalls) { publishStatus("paused-call-budget"); return; }
          journal.inFlight = {...descriptor, startedAt: new Date().toISOString()}; atomicWrite(pendingFile, journal);
          let result;
          try {
            result = await choose(model, observation(s, t, a, c), c.legal, P.hash(s.seed, s.tick, a.id));
            if (!result || typeof result.action !== "string" || !c.legal.includes(result.action) || R.keys.indexOf(result.action) < 0) {
              const e = new RunnerError("INVALID_ACTION", "Provider returned an invalid or unavailable action."); e.requestAttempted = true; throw e;
            }
          } catch (error) {
            const attempted = error.requestAttempted === true;
            const event = {...descriptor, outcome: attempted ? "failure" : "not-attempted", usage: {}, errorCode: safeCode(error), httpStatus: safeStatus(error)};
            if (attempted) { invocation.modelAttempts++; invocation.modelFailures++; }
            journal.attempts.push(event); addAttempt(journal.accounting, event); journal.inFlight = null;
            atomicWrite(pendingFile, journal);
            const failure = new RunnerError(safeCode(error), "Provider request failed" + (safeStatus(error) ? " (HTTP " + safeStatus(error) + ")" : "") + "; completed frames and journaled choices are preserved. No automatic retry was made.");
            failure.status = safeStatus(error); throw failure;
          }
          invocation.modelAttempts++; invocation.modelSuccesses++;
          const event = {...descriptor, outcome: "success", usage: usageNumbers(result.usage),
            provider: ["generic", "ollama", "gguf"].includes(result.provider) ? result.provider : "unknown",
            finishReason: typeof result.finishReason === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(result.finishReason) ? result.finishReason : null,
            latencyMs: Number.isFinite(result.latencyMs) && result.latencyMs >= 0 ? result.latencyMs : null};
          const attemptIndex = journal.attempts.length;
          journal.attempts.push(event); addAttempt(journal.accounting, event);
          action = result.action; journal.choices.push({...descriptor, action, attemptIndex}); journal.inFlight = null;
          // The accepted action and usage are durable before any simulator mutation.
          atomicWrite(pendingFile, journal);
        }
        if (model) frame[t.k].push(R.keys.indexOf(action));
        P.act(s, t, a, c, action); index++;
      }
      P.finish(s);
      journal.phase = "ready-to-commit"; journal.frame = frame; journal.finalStateHash = stateHash(s);
      atomicWrite(pendingFile, journal);
      r.frames.push(frame); r.ticks = s.tick; r.summary = s.towns.map(P.stats); r.runner.accounting = clone(journal.accounting);
      delete r.runner.pendingAccounting;
      r.status = "running"; r.runner.lastInvocation = {...invocation, status: "running"};
      atomicWrite(file, r);
      fs.unlinkSync(pendingFile); journal = null;
      console.log("Completed shift " + s.tick + " / " + goal);
    }
    publishStatus(s.tick >= s.days * 3 ? "complete" : "paused-shift-limit");
    require("./breakdown.cjs").writeReport(file, r);
    console.table(s.towns.map((t, i) => ({town: P.TOWNS[i].name, controller: r.models[i] ? "model" : P.TOWNS[i].policy, ...P.stats(t)})));
  } catch (error) {
    if (mutableStarted && r) {
      try { publishStatus("error", error); } catch (_) { console.error("Status write failed; preserve the completed replay and partial-shift journal for review."); }
    }
    throw error;
  } finally { release(); }
}
if (require.main === module) main().catch(error => {
  if (error instanceof RunnerError) console.error("Runner error [" + error.code + "]: " + error.message);
  else console.error("Runner error: an I/O or local runtime operation failed; preserve the replay and journal for review.");
  process.exitCode = 1;
});
