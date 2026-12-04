"use strict";
const Growth = (() => {
  const actions = {
    visit: ["Square", "Spend a shift getting to know a neighbor"],
    apprentice: ["Archive", "Learn a trade from a more experienced resident"],
    apologize: [
      "Square",
      "Offer restitution of one credit to someone you wronged",
    ],
  };
  const domains = ["Provisioning", "Craft", "Care", "Recovery"];
  const practice = {
    forage: "Provisioning",
    fish: "Provisioning",
    plant: "Provisioning",
    harvest: "Provisioning",
    chop: "Craft",
    mill: "Craft",
    work: "Craft",
    build: "Craft",
    repair: "Craft",
    tend: "Care",
    teach: "Care",
    rest: "Recovery",
    recharge: "Recovery",
  };
  const thresholds = [0, 5, 13, 28, 50];
  const stages = ["Novice", "Practiced", "Skilled", "Expert", "Master"];
  const modes = ["full", "individual", "relationships", "fixed"];
  const bound = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
  const learns = (s) =>
    s.development === "full" || s.development === "individual";
  const social = (s) =>
    s.development === "full" || s.development === "relationships";
  function resident() {
    return {
      xp: Object.fromEntries(domains.map((d) => [d, 0])),
      ties: {},
      contacts: [],
      q: {},
      pending: null,
      updates: 0,
      latest: null,
      milestones: [],
      lessons: 0,
    };
  }
  function state(a) {
    return a.energy < 35
      ? a.food < 2
        ? "Hungry and tired"
        : "Tired"
      : a.food < 2
        ? "Hungry"
        : "Supplied";
  }
  function utility(a) {
    return (
      Math.min(6, a.food) * 1.25 +
      Math.min(55, a.energy) * 0.15 +
      Math.min(8, a.cash) * 0.32 +
      Math.min(4, a.wood) * 0.15 +
      a.hp * 0.14
    );
  }
  function level(a, d) {
    const xp = a.growth.xp[d];
    let i = 0;
    while (i + 1 < thresholds.length && xp >= thresholds[i + 1]) i++;
    return i;
  }
  function addXP(a, d, amount, tick, reason) {
    const before = level(a, d);
    a.growth.xp[d] += amount;
    if (level(a, d) > before) {
      a.growth.milestones.unshift({
        tick,
        domain: d,
        level: level(a, d),
        reason,
      });
      a.growth.milestones.length = Math.min(8, a.growth.milestones.length);
    }
  }
  function estimate(a, context, k) {
    return a.growth.q[context]?.[k]?.value || 0;
  }
  function settle(a, next, choice, tick, terminal = false) {
    const g = a.growth,
      p = g.pending;
    if (!p) return;
    const reward = bound(utility(a) - p.before, -8, 8);
    const row = (g.q[p.context] ??= {});
    const cell = (row[p.action] ??= { value: 0, visits: 0 });
    const target = reward + (terminal ? 0 : 0.68 * estimate(a, next, choice));
    cell.value += 0.24 * (target - cell.value);
    cell.visits++;
    g.updates++;
    g.latest = {
      tick,
      action: p.action,
      context: p.context,
      reward,
      value: cell.value,
    };
    g.pending = null;
  }
  function begin(a, k, tick) {
    const context = state(a);
    settle(a, context, k, tick);
    a.growth.pending = { before: utility(a), context, action: k };
  }
  function trust(a, id, tick) {
    const e = a.growth.ties[id];
    return e ? e.trust * Math.pow(0.996, tick - e.tick) : 0;
  }
  function change(a, b, delta, k, tick, acted, wronged = false) {
    const g = a.growth;
    const e = (g.ties[b.id] ??= {
      trust: 0,
      tick,
      encounters: 0,
      grievance: 0,
      last: "",
      first: tick,
      history: [],
    });
    const before = trust(a, b.id, tick);
    e.trust = bound(before + delta, -1, 1);
    e.history.unshift({ tick, action: k, acted, before, after: e.trust });
    if (e.history.length > 4) e.history.pop();
    e.encounters++;
    e.tick = tick;
    e.last = k;
    if (wronged) e.grievance = Math.min(3, e.grievance + 1);
    g.contacts = g.contacts.filter((id) => id !== b.id);
    g.contacts.unshift(b.id);
    if (g.contacts.length > 8) g.contacts.pop();
  }
  function tieType(a, b, tick) {
    const e = a.growth.ties[b.id],
      v = trust(a, b.id, tick);
    if (!e) return "Unfamiliar";
    if (v <= -0.24) return "Wary";
    if (v >= 0.4 && trust(b, a.id, tick) >= 0.4 && e.encounters >= 3)
      return "Friends";
    if (v >= 0.22) return "Trusted";
    return "Acquaintance";
  }
  function arrange(s, t, a, sampled) {
    if (!social(s)) return sampled;
    const known = a.growth.contacts
      .map((id) => t.people[id])
      .filter((p) => p.alive && !sampled.includes(p));
    known.sort((x, y) => trust(a, y.id, s.tick) - trust(a, x.id, s.tick));
    const candidates = sampled.concat(known.slice(0, 1));
    return candidates.sort(
      (x, y) => trust(a, y.id, s.tick) - trust(a, x.id, s.tick),
    );
  }
  function options(s, t, a, near) {
    const companion = near[0];
    let mentor = null,
      subject = null,
      best = 0;
    for (const person of near)
      for (const d of domains) {
        const gap = person.growth.xp[d] - a.growth.xp[d];
        if (gap < 4) continue;
        const score =
          Math.min(gap, 30) + (social(s) ? trust(a, person.id, s.tick) * 5 : 0);
        if (score > best) {
          best = score;
          mentor = person;
          subject = d;
        }
      }
    const harmed = near.find((b) => (b.growth.ties[a.id]?.grievance || 0) > 0);
    return { companion, mentor, subject, harmed };
  }
  function perform(s, a, c, k) {
    let partner, msg;
    if (k === "visit") {
      partner = c.companion;
      msg = "Visited " + partner.name + " at the square";
    }
    if (k === "apprentice") {
      partner = c.mentor;
      const d = c.subject,
        points = Math.min(3, partner.growth.xp[d] - a.growth.xp[d]);
      addXP(a, d, points, s.tick, "Lesson from " + partner.name);
      a.growth.lessons++;
      msg =
        "Learned " +
        d.toLowerCase() +
        " from " +
        partner.name +
        " (+" +
        points +
        " XP)";
    }
    if (k === "apologize") {
      partner = c.harmed;
      a.cash--;
      partner.cash++;
      partner.growth.ties[a.id].grievance--;
      msg = "Paid 1 credit in restitution to " + partner.name;
    }
    return { peer: partner.id, msg };
  }
  function remember(s, t, a, k, peer) {
    if (practice[k]) addXP(a, practice[k], 1, s.tick, "Practice");
    if (peer === null) return;
    const other = t.people[peer];
    const changes = {
      gift: [0.05, 0.2],
      lend: [0.04, 0.12],
      repay: [0.06, 0.24],
      steal: [-0.03, -0.4],
      tend: [0.07, 0.22],
      teach: [0.06, 0.16],
      deliver: [0.09, 0.11],
      barter: [0.08, 0.08],
      visit: [0.13, 0.1],
      apprentice: [0.16, 0.08],
      apologize: [0.06, 0.22],
    };
    const delta = changes[k];
    if (!delta) return;
    change(a, other, delta[0], k, s.tick, true);
    change(other, a, delta[1], k, s.tick, false, k === "steal");
  }
  function socialScores(s, a, c, base) {
    base.visit = 0.28;
    base.apprentice = c.mentor ? 1.05 : 0;
    base.apologize = 0.6;
    if (!social(s)) return;
    for (const [k, b] of [
      ["gift", c.hungry],
      ["lend", c.borrower],
      ["barter", c.trader],
      ["visit", c.companion],
      ["apprentice", c.mentor],
      ["tend", c.sick],
      ["repay", c.creditor],
    ]) {
      if (b) base[k] += trust(a, b.id, s.tick) * 0.95;
    }
    if (c.rich) base.steal -= trust(a, c.rich.id, s.tick) * 1.25;
  }
  function contacts(a, t, tick) {
    return Object.keys(a.growth.ties)
      .map(Number)
      .sort(
        (x, y) =>
          Math.abs(trust(a, y, tick)) - Math.abs(trust(a, x, tick)) || x - y,
      );
  }
  function insights(s, t, a, c) {
    const context = state(a),
      row = a.growth.q[context] || {};
    return {
      condition: context,
      skills: Object.fromEntries(domains.map((d) => [d, stages[level(a, d)]])),
      actionExperience: learns(s)
        ? Object.entries(row)
            .filter(([k]) => c.legal.includes(k))
            .sort((x, y) => y[1].value - x[1].value)
            .slice(0, 3)
            .map(([k, v]) => [k, +v.value.toFixed(2), v.visits])
        : [],
      encounters: social(s)
        ? a.growth.contacts
            .slice(0, 3)
            .map((id) => [
              t.people[id].name,
              tieType(a, t.people[id], s.tick),
              a.growth.ties[id].last,
            ])
        : [],
      visitPartner: c.companion?.name,
      mentor: c.mentor ? [c.mentor.name, c.subject] : null,
      restitutionTo: c.harmed?.name,
    };
  }
  return {
    actions,
    domains,
    thresholds,
    stages,
    modes,
    resident,
    level,
    state,
    learns,
    social,
    estimate,
    begin,
    settle,
    trust,
    tieType,
    arrange,
    options,
    perform,
    remember,
    socialScores,
    contacts,
    insights,
  };
})();
if (typeof module !== "undefined") module.exports = Growth;
