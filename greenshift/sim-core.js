/* sim-core.js — GreenShift shared simulation core.
 * One dispatch engine for every level (house / city / country).
 * Works in the browser (window.SIM) and in node (module.exports) so the same
 * code can be unit-tested without a page.
 *
 * UNIT CONTRACT (do not break):
 *   energy flows are MW for a 1-hour tick  → 1 MW·h per tick
 *   emissions          kg/h  = MW × gCO2PerKWh        (no extra /1000)
 *   carbon cost        €     = kg / 1000 × €/t
 *   money              €     = MW × €/MWh
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SIM = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  /* ---------- wind power curve (turbine, not nameplate) ---------- */
  const WVP = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 25];
  const WCF = [0, 0.02, 0.06, 0.12, 0.20, 0.30, 0.42, 0.55, 0.72, 1.00, 1.0];
  function windCF(v) {
    if (!(v >= 3) || v > 25) return 0;                 // cut-in / cut-out
    for (let i = 1; i < WVP.length; i++) {
      if (v <= WVP[i]) {
        const f = (v - WVP[i - 1]) / (WVP[i] - WVP[i - 1]);
        return WCF[i - 1] + (WCF[i] - WCF[i - 1]) * f;
      }
    }
    return 1;
  }

  /* ---------- one hour of dispatch ----------
   * cfg:  { gridMode:'sync'|'island', importCap, ramps:{gas,coal}, reserveFloor }
   * in:   { demand, res:{solar,wind,hydro}, thermal:{gas,coal}, storage:{soc,cap,power},
   *         prev:{gas,coal}, v2g, arbitrage }
   * out:  flows (MW), soc after, reserve (MW), diagnostics
   */
  function dispatchHour(cfg, in_) {
    const island = cfg.gridMode === 'island';
    const impCap = island ? 0 : (cfg.importCap || 0);
    const bess = in_.storage || { soc: 0, cap: 0, power: 0 };
    const fast = in_.battery || null;            // optional second, fast pool (grid battery)
    const prev = in_.prev || { gas: 0, coal: 0 };
    const ramps = cfg.ramps || { gas: 1e9, coal: 1e9 };

    /* thermal floors: heat-led CHP + minimum stable generation */
    const gasFloor = Math.min((in_.thermal.gasMax || 0),
      Math.max((in_.thermal.gasMax || 0) * (in_.thermal.gasMinFrac || 0), in_.thermal.heatDemand * (in_.thermal.heatRatio || 0.55)));
    let gas = gasFloor;
    if (prev.gas > 0 && gasFloor < prev.gas && prev.gas - gasFloor > ramps.gas) gas = prev.gas - ramps.gas;
    let coal = Math.min((in_.thermal.coalMax || 0), (in_.thermal.coalMax || 0) * (in_.thermal.coalMinFrac || 0));
    if (prev.coal > 0 && coal < prev.coal && prev.coal - coal > ramps.coal) coal = prev.coal - ramps.coal;

    /* night arbitrage: grid charging only, never islanded */
    let arb = 0;
    if (in_.arbitrage && !island && bess.cap > 0 && bess.soc < bess.cap * 0.92) {
      arb = Math.max(0, Math.min(bess.power, (bess.cap - bess.soc) / (bess.eff || 0.9), impCap * 0.6));
    }

    const g = { solar: in_.res.solar || 0, wind: in_.res.wind || 0, hydro: in_.res.hydro || 0,
      gas, coal, batt: -arb, battF: 0, v2g: 0, imp: 0, arb, unserved: 0, curtail: 0 };
    const effB = bess.eff || 0.9, effF = fast ? (fast.eff || 0.9) : 0.9;
    let soc = bess.soc + arb * effB;
    let socF = fast ? fast.soc : 0;

    let net = g.solar + g.wind + g.hydro + g.gas + g.coal - in_.demand;

    if (net > 0) {
      let left = net;
      if (fast) {                                    // fast battery absorbs first
        const roomF = Math.min(fast.power, Math.max(0, (fast.cap - socF) / effF));
        const chF = Math.max(0, Math.min(left, roomF));
        socF += chF * effF; g.battF = -chF; left -= chF;
      }
      const room = Math.min(bess.power, Math.max(0, (bess.cap - soc) / effB));
      const ch = Math.max(0, Math.min(left, room));
      soc += ch * effB; g.batt -= ch; g.curtail = left - ch;
    } else {
      let def = -net;
      if (arb === 0 && fast) {                       // fast battery answers first
        const disF = Math.max(0, Math.min(def, fast.power, socF * effF));
        socF -= disF / effF; g.battF = disF; def -= disF;
      }
      if (arb === 0) {
        const dis = Math.max(0, Math.min(def, bess.power, soc * effB));
        soc -= dis / effB; g.batt += dis; def -= dis;
      }
      if (in_.v2g && def > 0.01) { const v = Math.min(def, in_.v2g); g.v2g = v; def -= v; }
      if ((in_.thermal.gasMax || 0) > 0) {
        const up = Math.min(def, in_.thermal.gasMax - g.gas, ramps.gas); g.gas += up; def -= up;
      }
      if ((in_.thermal.coalMax || 0) > 0) {
        const up = Math.min(def, in_.thermal.coalMax - g.coal, ramps.coal); g.coal += up; def -= up;
      }
      if (def > 0) { const im = Math.min(def, impCap); g.imp = im; def -= im; }
      if (def > 0.001) g.unserved = def;
    }
    soc = clamp(soc, 0, bess.cap);
    if (fast) socF = clamp(socF, 0, fast.cap);

    /* spinning reserve: ramp-limited thermal headroom, energy above a floor,
       import headroom only when interconnected */
    const thermRes = Math.min(Math.max(0, (in_.thermal.gasMax || 0) - g.gas), ramps.gas)
      + Math.min(Math.max(0, (in_.thermal.coalMax || 0) - g.coal), ramps.coal);
    const battRes = Math.min(bess.power, Math.max(0, soc - bess.cap * 0.10) * effB)
      + (fast ? Math.min(fast.power, Math.max(0, socF - fast.cap * 0.10) * effF) : 0);
    const impRes = island ? 0 : Math.max(0, impCap - g.imp);

    return {
      flows: g, soc, socF,
      reserve: thermRes + battRes + impRes,
      reservePct: (thermRes + battRes + impRes) / Math.max(in_.demand, 1) * 100,
      next: { gas: g.gas, coal: g.coal },
    };
  }

  /* ---------- money & carbon ---------- */
  function accountHour(flows, co2gPerKWh, prices) {
    let kg = 0, euro = 0;
    for (const k of Object.keys(flows)) {
      const v = flows[k];
      if (!v) continue;
      if (k === 'curtail' || k === 'arb') continue;          // arbitrage accounted at its own price
      const sign = k === 'batt' ? (v > 0 ? v : 0) : (v > 0 ? v : 0);
      if (k === 'unserved') { euro += v * (prices.unserved || 0); continue; }
      if (k === 'batt') { if (v > 0) euro += v * (prices.batt || 0); continue; }
      kg += sign * (co2gPerKWh[k] || 0);
      euro += sign * (prices[k] || 0);
    }
    if (flows.arb) { kg += flows.arb * (co2gPerKWh.imp || 0); euro += flows.arb * (prices.impOff || 0); }
    euro += kg / 1000 * (prices.carbonPerT || 0);
    return { kg, euro };
  }

  /* ---------- simulation-level invariants (shared by every level's tests) ---------- */
  function invariants(hours, opts) {
    opts = opts || {};
    const tol = opts.tol || 0.01;
    const out = [];
    let worstBal = 0, worstSoc = 0;
    for (const h of hours) {
      const f = h.flows || h;
      const supply = (f.solar || 0) + (f.wind || 0) + (f.hydro || 0) + (f.gas || 0) + (f.coal || 0)
        + (f.imp || 0) + (f.arb || 0) + (f.v2g || 0);
      const bal = Math.abs(supply + (f.batt || 0) + (f.battF || 0) + (f.unserved || 0)
        - (f.curtail || 0) - (f.exp || 0) - h.demand);
      worstBal = Math.max(worstBal, bal);
      if (h.soc != null && opts.bessCap != null) worstSoc = Math.max(worstSoc, Math.max(0, h.soc - opts.bessCap, -h.soc));
    }
    out.push({ name: 'energy balance closes every hour', ok: worstBal <= tol, detail: worstBal.toFixed(4) + ' MW' });
    if (opts.bessCap != null)
      out.push({ name: 'SoC within [0, capacity]', ok: worstSoc <= 1e-6, detail: worstSoc.toFixed(4) + ' MWh' });
    return out;
  }

  return { clamp, windCF, dispatchHour, accountHour, invariants,
    UNITS: { energy: 'MW per 1h tick → MWh', emissions: 'kg/h = MW × g/kWh', carbonEuro: 'kg/1000 × €/t', money: '€ = MW × €/MWh' } };
});
