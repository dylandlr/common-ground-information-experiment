const Tape = (() => {
  const P = typeof module !== "undefined" ? require("./engine.js") : Polis,
    keys = P.actionKeys;
  function header(s, models = Array(4).fill(null)) {
    return {
      format: "common-ground/" + s.version,
      seed: s.seed,
      n: s.n,
      days: s.days,
      scenario: s.scenario,
      ...(s.version >= 2 ? { planning: s.planning } : {}),
      ...(s.version === 3 ? { development: s.development } : {}),
      ticks: 0,
      models,
      frames: [],
    };
  }
  function validate(r) {
    if (
      !["common-ground/1", "common-ground/2", "common-ground/3"].includes(
        r?.format,
      ) ||
      !["Seasonal", "Lean season"].includes(r.scenario) ||
      (r.format === "common-ground/3" && !P.G.modes.includes(r.development)) ||
      (r.format !== "common-ground/1" &&
        ![undefined, "standard", "reserves"].includes(r.planning)) ||
      !Number.isInteger(r.ticks) ||
      r.ticks < 0 ||
      r.ticks > r.days * 3 ||
      !Array.isArray(r.models) ||
      r.models.length !== 4 ||
      r.models.some(
        (x) =>
          x !== null && (typeof x !== "string" || !x.length || x.length > 160),
      ) ||
      !Array.isArray(r.frames) ||
      (r.models.some(Boolean)
        ? r.frames.length !== r.ticks
        : r.frames.length !== 0)
    )
      throw Error("Invalid replay header");
    const s = P.create(r.seed, r.n, r.days, Number(r.format.slice(-1)));
    s.scenario = r.scenario;
    if (s.version === 3) s.development = r.development;
    if (s.version >= 2) s.planning = r.planning || "standard";
    return s;
  }
  function advance(s, r, observer) {
    if (s.tick >= r.ticks) return false;
    if (!r.models.some(Boolean)) return P.step(s, observer);
    const frame = r.frames[s.tick];
    if (!Array.isArray(frame) || frame.length !== 4)
      throw Error("Missing replay frame");
    P.start(s, observer);
    for (const t of s.towns) {
      const order = P.order(s, t),
        actions = frame[t.k];
      if (
        r.models[t.k] &&
        (!Array.isArray(actions) || actions.length !== order.length)
      )
        throw Error("Missing resident choices");
      for (const [i, a] of order.entries()) {
        const c = P.context(s, t, a),
          k = r.models[t.k] ? keys[actions[i]] : P.choose(s, t, a, c);
        if (!c.legal.includes(k))
          throw Error("Replay contains an unavailable action");
        const event = P.act(s, t, a, c, k);
        if (observer) observer(t, event);
      }
    }
    P.finish(s, observer);
    return true;
  }
  return { header, validate, advance, keys };
})();
if (typeof module !== "undefined") module.exports = Tape;
