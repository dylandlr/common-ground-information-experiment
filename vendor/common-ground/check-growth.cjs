"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const P = require("./engine");
const Tape = require("./replay");
const G = P.G;

function fixture() {
  const s = P.create(17, 16, 15, 3);
  P.start(s);
  const t = s.towns[0];
  return { s, t, a: t.people[0], b: t.people[1], outsider: t.people[2] };
}

// Two actions under different conditions produce independent temporal-difference updates.
{
  const { s, a, t } = fixture();
  Object.assign(a, { energy: 50, food: 0 });
  G.begin(a, "forage", 1);
  a.food = 4;
  G.begin(a, "rest", 2);
  assert(Math.abs(G.estimate(a, "Hungry", "forage") - 1.2) < 1e-9);
  a.hp -= 30;
  G.settle(a, null, null, 3, true);
  assert(G.estimate(a, "Supplied", "rest") < 0);
  assert.equal(G.estimate(a, "Supplied", "forage"), 0);
  assert.equal(a.growth.pending, null);
  s.development = "relationships";
  const c = P.context(s, t, a),
    base = P.choose(s, t, a, c);
  const alternate = c.legal.find((k) => k !== base);
  a.growth.q[G.state(a)][alternate] = { value: 100, visits: 1 };
  s.development = "full";
  assert.equal(P.choose(s, t, a, c), alternate);
}

// Reaching a practice threshold changes the goods or energy obtained from the same action.
for (const [action, domain, resource, bonus] of [
  ["forage", "Provisioning", "food", 1],
  ["work", "Craft", "cash", 1],
  ["rest", "Recovery", "energy", 3],
]) {
  const { s, t, a } = fixture();
  a.energy = 20;
  a.growth.xp[domain] = 4;
  function act() {
    const before = a[resource];
    P.act(s, t, a, P.context(s, t, a), action);
    return a[resource] - before;
  }
  const first = act();
  assert.equal(G.level(a, domain), 1);
  assert.equal(act() - first, bonus);
}

// Friendship is reciprocal; harm and repair change each resident's own memory.
{
  const { s, t, a, b, outsider } = fixture();
  for (let i = 0; i < 5; i++) G.remember(s, t, a, "visit", b.id);
  assert.equal(G.tieType(a, b, s.tick), "Friends");
  const current = G.trust(b, a.id, s.tick);
  assert(G.trust(b, a.id, s.tick + 50) < current);
  G.remember(s, t, a, "steal", b.id);
  assert(G.trust(b, a.id, s.tick) < current);
  assert.equal(b.growth.ties[a.id].grievance, 1);
  assert.equal(G.trust(outsider, a.id, s.tick), 0);
  const money = [a.cash, b.cash];
  P.act(s, t, a, { harmed: b }, "apologize");
  assert.equal(a.cash, money[0] - 1);
  assert.equal(b.cash, money[1] + 1);
  assert.equal(b.growth.ties[a.id].grievance, 0);
  assert.equal(b.growth.ties[a.id].history[0].acted, false);
  assert(G.trust(b, a.id, s.tick) < current);
  assert.equal(G.arrange(s, t, a, [outsider])[0], b);
  s.development = "individual";
  assert.deepEqual(G.arrange(s, t, a, [outsider]), [outsider]);
}

// Only sufficiently experienced residents can offer a lesson.
{
  const { s, t, a, b } = fixture();
  b.growth.xp.Care = 10;
  for (let i = 0; i < 3; i++) {
    const c = G.options(s, t, a, [b]);
    assert.equal(c.mentor, b);
    assert.equal(c.subject, "Care");
    P.act(s, t, a, c, "apprentice");
  }
  assert.equal(a.growth.xp.Care, 9);
  assert.equal(G.options(s, t, a, [b]).mentor, null);
  assert.equal(a.growth.lessons, 3);
}

// A saved prefix reconstructs each resident's pending update, skills and relationships.
{
  const s = P.create(83, 16, 15, 3);
  s.scenario = "Lean season";
  for (let i = 0; i < 17; i++) P.step(s);
  const tape = Tape.header(s);
  tape.ticks = s.tick;
  const imported = JSON.parse(JSON.stringify(tape)),
    resume = Tape.validate(imported);
  while (Tape.advance(resume, imported));
  assert.deepEqual(s, resume);
  while (P.step(s)) assert(P.step(resume));
  assert.deepEqual(s, resume);
  for (const v of [1, 2])
    assert.equal(P.create(17, 2, 1, v).towns[0].people[0].growth, undefined);
}

for (const file of process.argv.slice(2)) {
  const tape = JSON.parse(fs.readFileSync(file));
  const s = Tape.validate(tape);
  while (Tape.advance(s, tape));
  assert.deepEqual(s.towns.map(P.stats), tape.summary);
}
console.log(
  "Verified contextual updates, skill yields, reciprocal and directed ties, restitution, mentorship, policy feedback, and resume equivalence.",
);
