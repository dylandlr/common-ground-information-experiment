"use strict";
const assert = require("node:assert/strict"),
  P = require("./engine"),
  T = require("./replay"),
  Ledger = require("./ledger"),
  fs = require("node:fs");
const s = P.create(42, 4, 8, 2),
  t = s.towns[0],
  ledger = Ledger.create(s.n),
  [buyer, seller] = t.people;
function act(a, k) {
  const c = P.context(s, t, a);
  assert.ok(c.legal.includes(k), k);
  ledger.observe(t, P.act(s, t, a, c, k));
}
function total(asset) {
  return (
    t.people.reduce((n, a) => n + a[asset], 0) +
    (asset === "cash" ? 3 * t.orders.length : 0)
  );
}
P.start(s, ledger.observe);
buyer.cash = 12;
seller.wood = 4;
seller.food = 5;
const money = total("cash"),
  wood = total("wood");
act(buyer, "orderTimber");
assert.equal(t.orders[0].owner, buyer.id);
assert.equal(P.context(s, t, buyer).legal.includes("orderFood"), false);
assert.equal(P.context(s, t, buyer).legal.includes("deliver"), false);
act(seller, "deliver");
assert.equal(t.delivered, 1);
assert.equal(total("cash"), money);
assert.equal(total("wood"), wood);
assert.equal(buyer.wood, 2);
act(buyer, "orderFood");
act(buyer, "withdraw");
assert.equal(total("cash"), money);
act(buyer, "orderFood");
const deadline = t.orders[0].expires;
while (s.tick < deadline - 1) P.start(s, ledger.observe);
assert.equal(t.orders.length, 1);
P.start(s, ledger.observe);
assert.equal(t.refunded, 1);
assert.equal(total("cash"), money);
act(buyer, "orderFood");
buyer.alive = false;
P.start(s, ledger.observe);
assert.equal(t.refunded, 2);
assert.equal(t.orders.length, 0);
assert.equal(total("cash"), money);
assert.equal(
  ledger.towns[0].events.filter((e) => e.action === "refund").length,
  2,
);
assert.equal(
  t.posted,
  t.delivered + t.withdrawn + t.refunded + t.orders.length,
);
const old = require("./four-model-day1.json"),
  state = T.validate(old),
  book = Ledger.create(state.n);
while (T.advance(state, old, book.observe));
assert.deepEqual(old.summary, state.towns.map(P.stats));
assert.equal(book.towns[2].loans.length, 28);
assert.equal(book.towns[2].outstanding.size, 7);
for (const town of book.towns)
  for (const loan of town.loans) {
    const involved = town.residents[loan.borrower].filter(
      (e) => e.loan === loan,
    );
    assert.equal(involved.length, loan.repaid === null ? 1 : 2);
    assert(involved.every((e) => town.residents[loan.lender].includes(e)));
  }
for (const file of process.argv.slice(2)) {
  const tape = JSON.parse(fs.readFileSync(file)),
    sim = T.validate(tape),
    log = Ledger.create(sim.n);
  while (T.advance(sim, tape, log.observe));
  assert.deepEqual(tape.summary, sim.towns.map(P.stats));
  for (const town of sim.towns) {
    const b = log.towns[town.k];
    assert.equal(
      b.outstanding.size,
      town.people.filter((a) => a.debt !== null).length,
    );
    assert.equal(b.loans.length, town.counts.lend || 0);
    assert.equal(b.loans.length - b.outstanding.size, town.counts.repay || 0);
  }
}
console.log(
  "Verified transfers, escrow, withdrawal, expiry, closed accounts, per-resident tracking and exact historical replay.",
);
