"use strict";
const SocialLedger = (() => {
  const groups = {
    Loans: new Set(["lend", "repay"]),
    Requests: new Set(["request", "gift", "lend"]),
    Exchange: new Set([
      "barter",
      "orderFood",
      "orderTimber",
      "deliver",
      "withdraw",
      "refund",
    ]),
  };
  const tracked = new Set([
    ...Object.values(groups).flatMap((g) => [...g]),
    "visit",
    "apprentice",
    "apologize",
    "steal",
    "tend",
    "teach",
  ]);
  function create(size) {
    const towns = Array.from({ length: 4 }, () => ({
      events: [],
      residents: Array.from({ length: size }, () => []),
      loans: [],
      outstanding: new Map(),
      requests: [],
      latestRequest: new Map(),
    }));
    function observe(town, event) {
      if (!tracked.has(event.k)) return;
      const t = towns[town.k];
      const row = {
        tick: event.tick,
        action: event.k,
        actor: event.id,
        partner: event.peer ?? null,
        orderId: event.orderId ?? null,
        description: event.msg,
        loan: null,
        request: null,
      };
      t.events.push(row);
      t.residents[row.actor].push(row);
      if (row.partner !== null) t.residents[row.partner].push(row);
      if (row.action === "lend") {
        const loan = {
          id: t.loans.length + 1,
          lender: row.actor,
          borrower: row.partner,
          opened: row.tick,
          repaid: null,
        };
        t.loans.push(loan);
        t.outstanding.set(loan.borrower, loan);
        row.loan = loan;
      } else if (row.action === "repay") {
        const loan = t.outstanding.get(row.actor);
        if (!loan || loan.lender !== row.partner)
          throw Error("Repayment has no matching loan");
        loan.repaid = row.tick;
        row.loan = loan;
        t.outstanding.delete(row.actor);
      }
      if (row.action === "request") {
        row.request = {
          id: t.requests.length + 1,
          actor: row.actor,
          opened: row.tick,
          expires: row.tick + 4,
          answered: null,
          by: null,
        };
        t.latestRequest.set(row.actor, row.request);
        t.requests.push(row.request);
      } else if (row.action === "lend" || row.action === "gift") {
        const request = t.latestRequest.get(row.partner);
        if (
          request &&
          request.answered === null &&
          row.tick < request.expires
        ) {
          request.answered = row.tick;
          request.by = row.actor;
          row.request = request;
          t.latestRequest.delete(row.partner);
        }
      }
    }
    return { towns, observe };
  }
  return { create, groups };
})();
if (typeof module !== "undefined") module.exports = SocialLedger;
