"use strict";
const Polis = (() => {
  const G = typeof module !== "undefined" ? require("./growth.js") : Growth;
  const TOWNS = [
    {
      name: "Aster",
      color: "#99eed1",
      policy: "Mutual aid",
      aid: 1.15,
      civic: 0.5,
      market: -0.2,
      risk: -0.4,
    },
    {
      name: "Brasswick",
      color: "#f5c483",
      policy: "Exchange",
      aid: -0.25,
      civic: -0.2,
      market: 1.3,
      risk: 0.25,
    },
    {
      name: "Vesper",
      color: "#baaaff",
      policy: "Civic works",
      aid: 0.15,
      civic: 1.2,
      market: 0,
      risk: -0.2,
    },
    {
      name: "Redbank",
      color: "#fa9b91",
      policy: "Self-interest",
      aid: -0.7,
      civic: -0.5,
      market: 0.35,
      risk: 1.4,
    },
  ];
  const ACTIONS = {
    forage: ["Meadow", "Gather wild food"],
    fish: ["Dock", "Catch fish for personal stores"],
    plant: ["Farm", "Sow seed for a later harvest"],
    harvest: ["Farm", "Collect ripe crops"],
    chop: ["Grove", "Collect timber"],
    mill: ["Mill", "Sell timber for credits"],
    work: ["Works", "Earn wages"],
    recharge: ["Grid", "Spend one credit to restore energy"],
    rest: ["Homes", "Recover a little energy"],
    buy: ["Market", "Buy food from the market"],
    sell: ["Market", "Sell food to the market"],
    barter: ["Market", "Swap food for a neighbor’s timber"],
    donate: ["Granary", "Deposit food in the common store"],
    ration: ["Granary", "Draw from the common store"],
    gift: ["Square", "Give food to a hungry resident"],
    tend: ["Clinic", "Restore another resident’s health"],
    build: ["Works", "Invest timber in public infrastructure"],
    repair: ["Works", "Repair storm damage with timber"],
    research: ["Archive", "Develop more productive tools"],
    teach: ["Archive", "Pass a skill to a neighbor"],
    steal: ["Market", "Take credits from another resident"],
    patrol: ["Square", "Increase detection of theft"],
    propose: ["Hall", "Propose a change to ration policy"],
    approve: ["Hall", "Vote to approve the proposal"],
    reject: ["Hall", "Vote to reject the proposal"],
    request: ["Square", "Ask neighbors for food"],
    lend: ["Square", "Lend one food to a neighbor"],
    repay: ["Square", "Return food owed to a lender"],
    warn: ["Square", "Share a recent theft alert"],
    organize: ["Hall", "Recruit neighbors for public works"],
  };
  const CONTRACT_ACTIONS = {
    orderFood: ["Market", "Offer 3 credits for delivery of 2 food"],
    orderTimber: ["Market", "Offer 3 credits for delivery of 2 timber"],
    deliver: [
      "Market",
      "Fill the oldest order you can supply and collect its payment",
    ],
    withdraw: ["Market", "Withdraw your open order and recover its payment"],
  };
  const actionKeys = [
    ...Object.keys(ACTIONS),
    ...Object.keys(CONTRACT_ACTIONS),
    ...Object.keys(G.actions),
  ];
  const actionIndex = new Map(actionKeys.map((key, i) => [key, i]));
  function actionsFor(s) {
    if (s.version === 3)
      return { ...ACTIONS, ...CONTRACT_ACTIONS, ...G.actions };
    return s.version >= 2 ? { ...ACTIONS, ...CONTRACT_ACTIONS } : ACTIONS;
  }
  const lawNames = ["Open pantry", "Emergency reserve"];
  const first =
    "Ada Bea Cato Dara Eli Finn Gia Hana Idris Juno Kai Luz Mina Nico Orin Pia Quinn Rhea Sol Tala Uri Vale Wren Xavi Yara Zia".split(
      " ",
    );
  function hash(...ns) {
    let h = 2166136261;
    for (const n of ns) {
      h = Math.imul(h ^ (n >>> 0), 16777619);
      h ^= h >>> 15;
    }
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
    return (h ^ (h >>> 13)) >>> 0;
  }
  const rand = (...a) => hash(...a) / 4294967296;
  const cap = (x, a, b) => Math.max(a, Math.min(b, x));
  function create(seed = 42, n = 64, days = 90, version = 1) {
    if (
      ![1, 2, 3].includes(version) ||
      !Number.isInteger(seed) ||
      seed < 0 ||
      seed > 4294967295 ||
      !Number.isInteger(n) ||
      n < 2 ||
      n > 256 ||
      !Number.isInteger(days) ||
      days < 1 ||
      days > 365
    )
      throw Error("Invalid experiment settings");
    const towns = TOWNS.map((t, k) => ({
      k,
      n,
      ...(version >= 2
        ? { orders: [], posted: 0, delivered: 0, withdrawn: 0, refunded: 0 }
        : {}),
      people: Array.from({ length: n }, (_, id) => ({
        id,
        name:
          first[id % first.length] +
          " " +
          String.fromCharCode(65 + Math.floor(id / first.length)) +
          ".",
        alive: true,
        food: 2 + Math.floor(rand(seed, id, 1) * 4),
        energy: 65 + Math.floor(rand(seed, id, 2) * 28),
        hp: 100,
        hungerLoss: 0,
        exhaustionLoss: 0,
        deathTick: null,
        cash: 3 + Math.floor(rand(seed, id, 3) * 5),
        wood: 0,
        skill: 1,
        trust: 0.55,
        preference: rand(seed, id, 7) * 2 - 1,
        requestUntil: 0,
        workUntil: 0,
        debt: null,
        alertUntil: 0,
        robbed: -100,
        links: {},
        site: "Homes",
        last: "settled",
        memory: [],
        learn: {},
        ...(version === 3 ? { growth: G.resident() } : {}),
      })),
      store: n,
      stock: n * 2,
      crops: [],
      ripe: 0,
      works: 0,
      damage: 0,
      science: 0,
      security: 0,
      crime: 0,
      caught: 0,
      aid: 0,
      laws: 0,
      law: 0,
      proposal: null,
      events: [],
      counts: {},
      history: [],
      deaths: 0,
    }));
    return {
      version,
      ...(version >= 2 ? { planning: "standard" } : {}),
      ...(version === 3 ? { development: "full" } : {}),
      seed,
      n,
      days,
      tick: 0,
      towns,
      weather: "Mild",
      scenario: "Seasonal",
      overrides: [],
    };
  }
  function peers(t, a, s) {
    const p = t.people,
      ids = [];
    for (let i = 0; i < 6; i++) {
      const x =
        p[
          (a.id + 1 + (hash(s.seed, s.tick, a.id, i, 36) % (p.length - 1))) %
            p.length
        ];
      if (x.alive && !ids.includes(x)) ids.push(x);
    }
    return ids;
  }
  function context(s, t, a) {
    const sampled = peers(t, a, s);
    const near = s.version === 3 ? G.arrange(s, t, a, sampled) : sampled,
      hungry = near
        .filter(
          (x) =>
            (x.food < a.food - 1 || x.requestUntil > s.tick) && x.food < a.food,
        )
        .sort(
          (x, y) =>
            x.food -
            y.food +
            (y.requestUntil > s.tick ? 1 : 0) -
            (x.requestUntil > s.tick ? 1 : 0) +
            0.1 * ((a.links[y.id] || 0) - (a.links[x.id] || 0)),
        )[0],
      sick = near.filter((x) => x.hp < 95).sort((x, y) => x.hp - y.hp)[0],
      rich = near.filter((x) => x.cash > 0).sort((x, y) => y.cash - x.cash)[0],
      trader = near.find((x) => x.wood > 0 && x.food < 5),
      pupil = near.find((x) => x.skill < a.skill && x.skill < 5);
    const borrower = near.find((x) => x.debt === null && x.food < a.food - 1),
      creditor = a.debt === null ? null : t.people[a.debt];
    const o = {
      request: a.food <= 2 && a.requestUntil <= s.tick,
      lend: a.food >= 3 && borrower,
      repay: a.food >= 2 && creditor?.alive,
      warn: s.tick - a.robbed <= 3 && near.length > 0 && a.alertUntil <= s.tick,
      organize: near.length > 0 && t.works < 3 * t.n,
      forage: true,
      fish: true,
      plant: a.food >= 2,
      harvest: t.ripe > 0,
      chop: true,
      mill: a.wood >= 2,
      work: true,
      recharge: a.cash > 0 && a.energy < 91,
      rest: a.energy < 98,
      buy: a.cash >= 2 && t.stock >= 2,
      sell: a.food >= 3,
      barter: a.food >= 2 && trader,
      donate: a.food >= 3,
      ration: t.store > 0 && (!t.law || a.food < 2),
      gift: hungry && a.food >= 2,
      tend: sick && a.energy > 20,
      build: a.wood >= 2 && t.works < 3 * t.n,
      repair: a.wood > 0 && t.damage > 0,
      research: t.science < t.n * 3,
      teach: pupil,
      steal: rich,
      patrol: true,
      propose: !t.proposal && s.tick % 6 === 0,
      approve: t.proposal && !Object.hasOwn(t.proposal.votes, a.id),
      reject: t.proposal && !Object.hasOwn(t.proposal.votes, a.id),
    };
    let ownOrder, delivery;
    if (s.version >= 2) {
      ownOrder = t.orders.find((order) => order.owner === a.id);
      delivery = t.orders.find(
        (order) =>
          order.owner !== a.id &&
          t.people[order.owner].alive &&
          a[order.item] >= 2,
      );
      o.orderFood = o.orderTimber = !ownOrder && a.cash >= 3;
      o.deliver = Boolean(delivery);
      o.withdraw = Boolean(ownOrder);
    }
    const grow = s.version === 3 ? G.options(s, t, a, near) : {};
    if (s.version === 3) {
      o.visit = Boolean(grow.companion);
      o.apprentice = Boolean(grow.mentor);
      o.apologize = Boolean(grow.harmed) && a.cash > 0;
    }
    return {
      ...grow,
      ownOrder,
      delivery,
      legal: Object.keys(o).filter((k) => o[k]),
      near,
      borrower,
      creditor,
      hungry,
      sick,
      rich,
      trader,
      pupil,
    };
  }
  function choose(s, t, a, c) {
    const p = TOWNS[t.k],
      low = cap(3 - a.food, 0, 3),
      fatigue = (65 - a.energy) / 16,
      need = (5 - a.cash) * 0.25,
      eco = Number(s.weather === "Drought"),
      base = {
        orderFood: low * 0.65 + p.market * 0.35 - 0.35,
        orderTimber: (a.wood < 2 ? 0.6 : -0.8) + p.civic * 0.35,
        deliver: 0.75 + need + p.market * 0.45,
        withdraw: -0.55 + need * 0.45,
        forage: 0.15 + low * 0.9 - eco * 0.8,
        fish: 0.05 + low * 0.85,
        plant:
          0.15 +
          p.civic * 0.35 +
          Math.max(0, 1 - (t.ripe + t.crops.length) / t.n),
        harvest: 0.45 + low,
        chop: 0.75 - a.wood * 0.48 + p.civic * 0.3,
        mill: 0.3 + p.market * 0.4 + need,
        work: 0.18 + need + p.market * 0.45,
        recharge: fatigue + 1,
        rest: fatigue * 0.82 + 0.2,
        buy: low * 0.95 + p.market * 0.35 - 0.25,
        sell: (a.food - 4) * 0.45 + need + 0.4 * p.market,
        barter: 0.3 + p.market * 0.8,
        donate: (a.food - 3) * 0.38 + p.aid + 0.25 - (t.store / t.n) * 0.45,
        ration: low * 0.95 + 0.15 + (1 - a.trust) * 0.5,
        gift: p.aid + 0.4 + (a.food - 3) * 0.24,
        tend: 0.4 + p.aid,
        build: 1 + p.civic + (a.workUntil > s.tick ? 0.9 : 0),
        repair: 1.4 + p.civic,
        research: 0.65 + p.civic * 0.65,
        teach: 0.25 + p.aid,
        steal:
          -1.05 + need * 0.5 + p.risk + (1 - a.trust) * 0.8 - t.security / t.n,
        request: low * 0.68 - 0.1,
        lend: p.aid * 0.55 + 0.22,
        repay: 1.4 + p.aid * 0.45,
        warn: 0.65 + p.aid * 0.5,
        organize: 0.2 + p.civic * 0.7,
        patrol:
          0.25 +
          (a.alertUntil > s.tick ? 1.1 : 0) +
          p.civic * 0.25 +
          (t.crime / (t.n + s.tick)) * 1.4,
        propose: 0.8 + p.civic,
        approve: 0.7 + p.civic + (t.law ? 0.2 : 0),
        reject: 0.35 + p.risk * 0.45,
      };
    // A contract consumes this shift. Price the food, charge and credit
    // reserve that would remain before the next meal.
    if (s.version >= 2 && s.planning === "reserves") {
      const meal =
        s.scenario === "Lean season" && s.weather === "Drought" ? 3 : 1;
      const urgency = cap((30 - a.energy) / 8, 0, 4);
      for (const key of ["orderFood", "orderTimber", "deliver", "withdraw"]) {
        const deliveryCost =
          key === "deliver" && c.delivery?.item === "food" ? 2 : 0;
        const foodShortfall = Math.max(0, meal + 1 - a.food + deliveryCost);
        base[key] -= urgency + Math.min(5, foodShortfall * 1.65);
      }
      if (a.cash - 3 < 1) {
        base.orderFood -= 1.75;
        base.orderTimber -= 1.75;
      }
    }
    if (s.version === 3) G.socialScores(s, a, c, base);
    const condition = s.version === 3 ? G.state(a) : null;
    let best = -Infinity,
      action;
    for (const k of c.legal) {
      const i = actionIndex.get(k),
        u = Math.max(0.00001, rand(s.seed, s.tick, a.id, i, 93));
      const score =
        base[k] -
        Math.log(-Math.log(u)) * 0.67 +
        (s.version === 3
          ? G.learns(s)
            ? G.estimate(a, condition, k) * 0.6
            : 0
          : (a.learn[k] || 0) * 0.35) +
        a.preference * Math.sin(i + 1) * 0.45;
      if (score > best) {
        action = k;
        best = score;
      }
    }
    return action;
  }
  function note(t, tick, id, k, msg) {
    const e = { tick, id, k, msg };
    t.events.push(e);
    if (t.events.length > 170) t.events.shift();
    if (id !== null) {
      let m = t.people[id].memory;
      m.push(e);
      if (m.length > 8) m.shift();
    }
    return e;
  }
  function act(s, t, a, c, k) {
    let peer = null,
      orderId = null;
    let msg = "",
      q,
      old = a.food + a.cash * 0.4 + a.energy * 0.08,
      tech = Math.floor(t.science / t.n),
      bonus = Math.floor(Math.max(0, t.works - t.damage) / t.n),
      gain = (v) => {
        a.food += v;
        return "+" + v + " food";
      };
    if (s.version === 3) G.begin(a, k, s.tick);
    const practiced = (d) => (s.version === 3 ? G.level(a, d) : 0);
    switch (k) {
      case "forage":
        msg = gain(
          Math.max(
            1,
            3 +
              tech +
              practiced("Provisioning") -
              (s.weather === "Drought" ? 2 : 0),
          ),
        );
        break;
      case "fish":
        msg = gain(
          1 +
            Math.floor(rand(s.seed, s.tick, a.id, 71) * (3 + tech)) +
            (s.weather === "Rain" ? 1 : 0),
        );
        break;
      case "plant":
        a.food--;
        t.crops.push(s.tick + 5);
        msg = "Sowed a plot · ripens in 5 shifts";
        break;
      case "harvest":
        q = Math.min(4 + a.skill + practiced("Provisioning"), t.ripe);
        t.ripe -= q;
        msg = gain(q);
        break;
      case "chop":
        a.wood += 2 + tech + practiced("Craft");
        msg = "Collected " + (2 + tech + practiced("Craft")) + " timber";
        break;
      case "mill":
        a.wood -= 2;
        a.cash += 4 + bonus;
        msg = "Milled 2 timber for " + (4 + bonus) + " credits";
        break;
      case "work":
        a.cash += 3 + bonus + practiced("Craft");
        msg = "Earned " + (3 + bonus + practiced("Craft")) + " credits";
        break;
      case "recharge":
        a.cash--;
        a.energy = cap(
          a.energy + 40 + bonus * 3 + 3 * practiced("Recovery"),
          0,
          100,
        );
        msg = "Paid 1 credit to recharge";
        break;
      case "rest":
        a.energy = cap(a.energy + 21 + 3 * practiced("Recovery"), 0, 100);
        a.hp = cap(a.hp + 2, 0, 100);
        msg = "Recovered at home";
        break;
      case "buy":
        a.cash -= 2;
        t.stock -= 2;
        msg = gain(2);
        break;
      case "sell":
        a.food -= 2;
        t.stock += 2;
        a.cash += 2;
        msg = "Sold 2 food for 2 credits";
        break;
      case "barter":
        peer = c.trader.id;
        a.food--;
        c.trader.food++;
        a.wood++;
        c.trader.wood--;
        msg = "Traded food for timber with " + c.trader.name;
        break;
      case "donate":
        a.food -= 2;
        t.store += 2;
        t.aid++;
        msg = "Deposited 2 food in the granary";
        break;
      case "ration":
        q = Math.min(2, t.store);
        t.store -= q;
        msg = gain(q) + " from public reserves";
        break;
      case "gift":
        peer = c.hungry.id;
        c.hungry.links[a.id] = (c.hungry.links[a.id] || 0) + 1;
        c.hungry.requestUntil = 0;
        a.food--;
        c.hungry.food++;
        c.hungry.trust = cap(c.hungry.trust + 0.08, 0, 1);
        t.aid++;
        msg = "Shared food with " + c.hungry.name;
        break;
      case "tend":
        peer = c.sick.id;
        q = c.sick;
        q.hp = cap(q.hp + 16 + a.skill + 4 * practiced("Care"), 0, 100);
        t.aid++;
        msg = "Treated " + q.name + " at the clinic";
        break;
      case "build":
        a.wood -= 2;
        t.works++;
        msg = "Added 1 unit of public infrastructure";
        break;
      case "repair":
        a.wood--;
        t.damage--;
        msg = "Repaired storm damage";
        break;
      case "research":
        t.science++;
        a.skill = Math.min(5, a.skill + 1);
        msg = "Added 1 research point";
        break;
      case "teach":
        peer = c.pupil.id;
        c.pupil.skill++;
        t.aid++;
        msg = "Taught " + c.pupil.name + " a production skill";
        break;
      case "steal":
        peer = c.rich.id;
        t.crime++;
        if (
          rand(s.seed, s.tick, a.id, 82) < Math.min(0.9, 0.1 + t.security / t.n)
        ) {
          t.caught++;
          q = Math.min(a.cash, 2);
          a.cash -= q;
          c.rich.cash += q;
          msg = "Caught stealing from " + c.rich.name + " · fine " + q;
        } else {
          q = Math.min(2, c.rich.cash);
          c.rich.cash -= q;
          a.cash += q;
          msg = "Stole " + q + " credits from " + c.rich.name;
        }
        c.rich.robbed = s.tick;
        c.rich.trust = cap(c.rich.trust - 0.12, 0, 1);
        break;
      case "patrol":
        t.security += 1;
        msg = "Patrolled the square";
        break;
      case "propose":
        t.proposal = { votes: {}, end: s.tick + 3, law: 1 - t.law };
        msg = "Proposed " + lawNames[1 - t.law];
        break;
      case "approve":
      case "reject":
        t.proposal.votes[a.id] = k === "approve";
        msg =
          (k === "approve" ? "Backed " : "Opposed ") + lawNames[t.proposal.law];
        break;
      case "request":
        a.requestUntil = s.tick + 4;
        msg = "Asked neighbors for food";
        break;
      case "lend":
        peer = c.borrower.id;
        a.food--;
        c.borrower.food++;
        c.borrower.debt = a.id;
        c.borrower.requestUntil = 0;
        msg = "Lent 1 food to " + c.borrower.name;
        break;
      case "repay":
        peer = c.creditor.id;
        a.food--;
        c.creditor.food++;
        c.creditor.links[a.id] = (c.creditor.links[a.id] || 0) + 1;
        a.debt = null;
        msg = "Repaid " + c.creditor.name + " with 1 food";
        break;
      case "warn":
        a.alertUntil = s.tick + 4;
        for (const x of c.near) x.alertUntil = s.tick + 4;
        msg = "Alerted " + c.near.length + " neighbors to recent theft";
        break;
      case "organize":
        for (const x of c.near) x.workUntil = s.tick + 3;
        msg = "Invited " + c.near.length + " neighbors to help build";
        break;
      case "orderFood":
      case "orderTimber": {
        const item = k === "orderFood" ? "food" : "wood";
        a.cash -= 3;
        orderId = ++t.posted;
        t.orders.push({
          id: orderId,
          owner: a.id,
          item,
          opened: s.tick,
          expires: s.tick + 6,
        });
        msg =
          "Offered 3 credits for 2 " + (item === "food" ? "food" : "timber");
        break;
      }
      case "deliver": {
        const order = c.delivery;
        orderId = order.id;
        const buyer = t.people[order.owner];
        peer = buyer.id;
        a[order.item] -= 2;
        buyer[order.item] += 2;
        a.cash += 3;
        t.orders.splice(t.orders.indexOf(order), 1);
        t.delivered++;
        msg =
          "Delivered 2 " +
          (order.item === "food" ? "food" : "timber") +
          " to " +
          buyer.name +
          " for 3 credits";
        break;
      }
      case "withdraw":
        orderId = c.ownOrder.id;
        t.orders.splice(t.orders.indexOf(c.ownOrder), 1);
        a.cash += 3;
        t.withdrawn++;
        msg = "Withdrew order and recovered 3 credits";
        break;
      case "apologize":
      case "apprentice":
      case "visit": {
        const outcome = G.perform(s, a, c, k);
        peer = outcome.peer;
        msg = outcome.msg;
        break;
      }
      default:
        throw Error("Unknown action " + k);
    }
    a.energy = cap(a.energy - 4, 0, 100);
    a.site = (ACTIONS[k] || CONTRACT_ACTIONS[k] || G.actions[k])[0];
    a.last = k;
    t.counts[k] = (t.counts[k] || 0) + 1;
    a.learn[k] =
      0.8 * (a.learn[k] || 0) +
      0.2 * cap(a.food + a.cash * 0.4 + a.energy * 0.08 - old, -3, 3);
    if (s.version === 3) G.remember(s, t, a, k, peer);
    const event = note(t, s.tick, a.id, k, msg);
    if (peer !== null) event.peer = peer;
    if (orderId !== null) event.orderId = orderId;
    return event;
  }
  function stats(t) {
    const alive = t.people.filter((a) => a.alive);
    return {
      alive: alive.length,
      crimes: t.crime,
      caught: t.caught,
      aid: t.aid,
      laws: t.laws,
      food: t.store,
      energy: alive.length
        ? Math.round(alive.reduce((m, a) => m + a.energy, 0) / alive.length)
        : 0,
    };
  }
  function start(s, observer) {
    if (s.tick >= s.days * 3) return false;
    s.tick++;
    let day = Math.ceil(s.tick / 3),
      w = rand(s.seed, Math.floor((day - 1) / 3), 811);
    s.weather =
      s.scenario === "Lean season" && day % 12 < 6
        ? "Drought"
        : w < 0.19
          ? "Drought"
          : w < 0.38
            ? "Rain"
            : w < 0.46
              ? "Storm"
              : "Mild";
    for (const t of s.towns) {
      if (s.version >= 2) {
        t.orders = t.orders.filter((order) => {
          if (s.tick < order.expires && t.people[order.owner].alive)
            return true;
          t.people[order.owner].cash += 3;
          t.refunded++;
          const event = note(
            t,
            s.tick,
            order.owner,
            "refund",
            "Open order closed and 3 credits returned",
          );
          event.orderId = order.id;
          if (observer) observer(t, event);
          return false;
        });
      }
      let extra = 0;
      while (t.crops.length && t.crops[0] <= s.tick) {
        t.crops.shift();
        extra += s.weather === "Drought" ? 2 : 5;
      }
      t.ripe += extra;
      t.security *= 0.86;
      if (s.tick % 3 === 1) {
        t.stock += Math.ceil(t.n * (s.weather === "Drought" ? 0.04 : 0.13));
        if (s.weather === "Storm")
          t.damage = Math.min(t.works, t.damage + Math.ceil(t.n * 0.09));
      }
      if (t.proposal && s.tick >= t.proposal.end) {
        const v = Object.values(t.proposal.votes),
          yes = v.filter(Boolean).length,
          pass =
            v.length >= Math.ceil((t.n - t.deaths) * 0.25) &&
            yes >= v.length * 0.7;
        if (pass) {
          t.law = t.proposal.law;
          t.laws++;
        }
        const event = note(
          t,
          s.tick,
          null,
          "ballot",
          lawNames[t.proposal.law] +
            " " +
            (pass ? "adopted" : "failed") +
            " · " +
            yes +
            " yes / " +
            (v.length - yes) +
            " no",
        );
        if (observer) observer(t, event);
        t.proposal = null;
      }
    }
    return true;
  }
  function order(s, t) {
    return t.people
      .filter((a) => a.alive)
      .sort(
        (a, b) =>
          hash(s.seed, s.tick, a.id, 10) - hash(s.seed, s.tick, b.id, 10),
      );
  }
  function finish(s, observer) {
    for (const t of s.towns) {
      for (const a of t.people) {
        if (!a.alive) continue;
        if (s.tick % 3 === 0) {
          const meal =
              s.scenario === "Lean season" && s.weather === "Drought" ? 3 : 1,
            short = Math.max(0, meal - a.food);
          a.food = Math.max(0, a.food - meal);
          a.hp -= short * 16;
          a.hungerLoss += short * 16;
          a.energy = Math.max(
            0,
            a.energy - 5 - (s.weather === "Storm" ? 4 : 0),
          );
          if (a.food > 1 && a.energy > 15) a.hp = Math.min(100, a.hp + 1);
        }
        if (a.energy === 0) {
          a.hp -= 10;
          a.exhaustionLoss += 10;
        }
        if (a.hp <= 0) {
          a.hp = 0;
          a.alive = false;
          a.deathTick = s.tick;
          if (s.version === 3) G.settle(a, null, null, s.tick, true);
          t.deaths++;
          const event = note(t, s.tick, a.id, "death", "Died from deprivation");
          if (observer) observer(t, event);
        }
      }
      if (s.tick % 3 === 0) t.history.push(stats(t));
    }
  }
  function step(s, observer) {
    if (!start(s, observer)) return false;
    for (const t of s.towns)
      for (const a of order(s, t)) {
        const c = context(s, t, a),
          k = choose(s, t, a, c),
          e = act(s, t, a, c, k);
        if (observer) observer(t, e);
      }
    finish(s, observer);
    return true;
  }
  return {
    G,
    TOWNS,
    ACTIONS,
    CONTRACT_ACTIONS,
    actionKeys,
    actionsFor,
    lawNames,
    rand,
    hash,
    create,
    stats,
    start,
    order,
    context,
    choose,
    act,
    finish,
    step,
  };
})();
if (typeof module !== "undefined") module.exports = Polis;
