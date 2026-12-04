const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  P = require("./engine"),
  R = require("./replay");
function simulate(seed, n, days, scenario) {
  const s = P.create(seed, n, days);
  s.scenario = scenario;
  while (P.step(s));
  return s;
}
const s = simulate(42, 64, 90, "Seasonal");
assert.deepEqual(s, simulate(42, 64, 90, "Seasonal"));
assert.equal(s.tick, 270);
let seen = new Set();
for (const t of s.towns) {
  assert.equal(t.history.length, 90);
  for (const a of t.people) {
    assert.ok(
      a.food >= 0 && a.cash >= 0 && a.wood >= 0 && a.energy >= 0 && a.hp >= 0,
    );
    assert.ok(a.memory.length <= 8);
  }
  Object.keys(t.counts).forEach((x) => seen.add(x));
  assert.equal(t.crime, t.counts.steal || 0);
  assert.ok(t.caught <= t.crime);
  assert.equal(t.n, t.deaths + P.stats(t).alive);
}
assert.deepEqual([...seen].sort(), Object.keys(P.ACTIONS).sort());
const r = R.header(s);
r.ticks = s.tick;
const duplicate = R.validate(r);
while (duplicate.tick < r.ticks) R.advance(duplicate, r);
assert.deepEqual(duplicate, s);
const testModel = P.create(13, 10, 3),
  mock = R.header(testModel, ["test", null, null, null]);
while (P.start(testModel)) {
  let f = [[], null, null, null];
  for (const t of testModel.towns)
    for (const a of P.order(testModel, t)) {
      const c = P.context(testModel, t, a),
        k = t.k === 0 ? c.legal[0] : P.choose(testModel, t, a, c);
      if (t.k === 0) f[0].push(R.keys.indexOf(k));
      P.act(testModel, t, a, c, k);
    }
  P.finish(testModel);
  mock.frames.push(f);
  mock.ticks++;
}
const repeat = R.validate(mock);
while (R.advance(repeat, mock));
assert.deepEqual(repeat, testModel);
for (const path of process.argv.slice(2)) {
  const data = JSON.parse(fs.readFileSync(path, "utf8")),
    state = R.validate(data);
  while (state.tick < data.ticks) R.advance(state, data);
  assert.deepEqual(state.towns.map(P.stats), data.summary);
}
const stress = simulate(42, 256, 15, "Lean season");
assert.ok(stress.towns.every((t) => t.history.length === 15));
console.log(
  "Verified deterministic runs, all " +
    seen.size +
    " actions, resource bounds, mixed-controller replay, and 1,024 residents.",
);
