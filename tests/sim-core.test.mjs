#!/usr/bin/env node
/* Pure-node physics/units tests for sim-core.js — no browser needed.
 * Run: node tests/sim-core.test.mjs
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
import fs from 'node:fs';
import vm from 'node:vm';
/* sim-core.js is a UMD classic script (loaded via <script> in the page), so in
   node we evaluate it the way the browser does, with a fake `module` object. */
const src = fs.readFileSync(new URL('../greenshift/sim-core.js', import.meta.url), 'utf8');
const mod = { exports: {} };
vm.runInNewContext(src, { module: mod, exports: mod.exports, globalThis: {}, console });
const SIM = mod.exports;

let pass = 0; const fails = [];
const ok = (n, c, d = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); }
  else { fails.push(`${n}${d ? ' — ' + d : ''}`); console.log(`  ✗ ${n}${d ? ' — ' + d : ''}`); } };
const sec = t => console.log(`\n▸ ${t}`);
const near = (a, b, t) => Math.abs(a - b) <= t;

const CO2 = { solar: 45, wind: 11, hydro: 24, gas: 400, coal: 1000, imp: 275 };
const PRICE = { solar: 45, wind: 60, hydro: 55, gas: 55, coal: 35, imp: 120, impOff: 60,
  v2g: 40, unserved: 2000, carbonPerT: 80, batt: 0 };
const base = (over = {}) => Object.assign({
  gridMode: 'sync', importCap: 80, ramps: { gas: 36, coal: 15 },
}, over);

/* ---------------- units ---------------- */
sec('Unit contract');
{
  // 1 MW of coal for one hour = 1000 kg CO2 = 80 € at 80 €/t
  const a = SIM.accountHour({ coal: 1 }, CO2, PRICE);
  ok('1 MW coal·h = 1000 kg CO₂', near(a.kg, 1000, 1e-9), String(a.kg));
  ok('…and 80 € carbon cost', near(a.euro, 80 + 35, 1e-9), String(a.euro.toFixed(1)));
  const g = SIM.accountHour({ gas: 1 }, CO2, PRICE);
  ok('1 MW gas·h = 400 kg CO₂', near(g.kg, 400, 1e-9), String(g.kg));
  ok('…cost = fuel 55 + carbon 32', near(g.euro, 55 + 32, 1e-9), String(g.euro.toFixed(1)));
  const s = SIM.accountHour({ solar: 10 }, CO2, PRICE);
  ok('solar has fuel 45 €/MWh and almost no carbon', near(s.euro, 450 + 0.08 * 10 * 45, 1e-6), String(s.euro.toFixed(1)));
}

/* ---------------- wind curve ---------------- */
sec('Wind power curve');
ok('cut-in below 3 m/s is zero', SIM.windCF(2.9) === 0);
ok('cut-out above 25 m/s is zero', SIM.windCF(26) === 0);
ok('rated from 12 m/s', SIM.windCF(12) === 1 && SIM.windCF(13) === 1 && SIM.windCF(11.9) < 1);
{
  let mono = true, prev = -1;
  for (let v = 3; v <= 12; v += 0.25) { const c = SIM.windCF(v); if (c < prev - 1e-12) mono = false; prev = c; }
  ok('monotonic between cut-in and rated', mono);
  ok('never exceeds 1', [3, 6, 9, 12, 20].every(v => SIM.windCF(v) <= 1));
}

/* ---------------- dispatch order ---------------- */
sec('Dispatch order and floors');
{
  // demand below the combined must-run floors → thermal holds minimum, excess curtails
  const low = SIM.dispatchHour(base(), {
    demand: 10, res: { solar: 0, wind: 0, hydro: 0 },
    thermal: { gasMax: 40, gasMinFrac: 0.4, coalMax: 60, coalMinFrac: 0.5, heatDemand: 0 },
    storage: { soc: 0, cap: 0, power: 0 }, prev: { gas: 0, coal: 0 },
  });
  ok('gas holds its stable minimum', near(low.flows.gas, 16, 1e-9), String(low.flows.gas));
  ok('coal holds its stable minimum', near(low.flows.coal, 30, 1e-9), String(low.flows.coal));
  ok('the must-run surplus is curtailed, not wasted', near(low.flows.curtail, 46 - 10, 1e-6),
    low.flows.curtail.toFixed(1) + ' MW');

  // demand above the floors → thermal climbs toward the deficit
  const high = SIM.dispatchHour(base(), {
    demand: 100, res: { solar: 0, wind: 0, hydro: 0 },
    thermal: { gasMax: 40, gasMinFrac: 0.4, coalMax: 60, coalMinFrac: 0.5, heatDemand: 0 },
    storage: { soc: 0, cap: 0, power: 0 }, prev: { gas: 16, coal: 30 },
  });
  ok('thermal climbs to cover demand before importing',
    high.flows.gas + high.flows.coal + high.flows.imp >= 100 - 1e-6,
    `${high.flows.gas.toFixed(0)}+${high.flows.coal.toFixed(0)}+${high.flows.imp.toFixed(0)} MW`);
}
{
  // heat-led floor beats the 40 % minimum
  const r = SIM.dispatchHour(base(), {
    demand: 200, res: { solar: 0, wind: 0, hydro: 0 },
    thermal: { gasMax: 60, gasMinFrac: 0.4, coalMax: 0, coalMinFrac: 0.5, heatDemand: 30, heatRatio: 0.55 },
    storage: { soc: 0, cap: 0, power: 0 }, prev: { gas: 0, coal: 0 },
  });
  ok('heat demand lifts the gas floor above 40 %', r.flows.gas >= 30 / 0.55 - 1e-9,
    r.flows.gas.toFixed(1) + ' MW (floor ' + (30 / 0.55).toFixed(1) + ')');
}
{
  // ramp limits how fast gas can climb
  const r = SIM.dispatchHour(base({ ramps: { gas: 20, coal: 0 } }), {
    demand: 300, res: { solar: 0, wind: 0, hydro: 0 },
    thermal: { gasMax: 100, gasMinFrac: 0.4, coalMax: 0, coalMinFrac: 0.5, heatDemand: 0 },
    storage: { soc: 0, cap: 0, power: 0 }, prev: { gas: 40, coal: 0 },
  });
  ok('gas cannot jump more than the ramp in one hour', near(r.flows.gas, 60, 1e-9),
    r.flows.gas.toFixed(1) + ' MW from 40 with ±20 ramp');
}

/* ---------------- storage ---------------- */
sec('Storage, reserve and grid mode');
{
  const empty = SIM.dispatchHour(base(), {
    demand: 120, res: { solar: 0, wind: 0, hydro: 0 },
    thermal: { gasMax: 40, gasMinFrac: 0.4, coalMax: 0, coalMinFrac: 0.5, heatDemand: 0 },
    storage: { soc: 0, cap: 100, power: 50 }, prev: { gas: 20, coal: 0 },
  });
  const full = SIM.dispatchHour(base(), {
    demand: 120, res: { solar: 0, wind: 0, hydro: 0 },
    thermal: { gasMax: 40, gasMinFrac: 0.4, coalMax: 0, coalMinFrac: 0.5, heatDemand: 0 },
    storage: { soc: 90, cap: 100, power: 50 }, prev: { gas: 20, coal: 0 },
  });
  ok('an empty battery credits no reserve', empty.reserve < full.reserve,
    `${empty.reserve.toFixed(1)} vs ${full.reserve.toFixed(1)} MW`);
  ok('battery reserve is capped by its inverter', full.reserve <= 50 + 36 + 80 + 1e-9,
    full.reserve.toFixed(1));

  const isl = SIM.dispatchHour(base({ gridMode: 'island' }), {
    demand: 120, res: { solar: 0, wind: 0, hydro: 0 },
    thermal: { gasMax: 40, gasMinFrac: 0.4, coalMax: 0, coalMinFrac: 0.5, heatDemand: 0 },
    storage: { soc: 90, cap: 100, power: 50 }, prev: { gas: 20, coal: 0 },
  });
  ok('islanded mode imports nothing', isl.flows.imp === 0);
  ok('…and gets no import reserve credit', isl.reserve < full.reserve - 40,
    `${isl.reserve.toFixed(1)} vs ${full.reserve.toFixed(1)} MW`);
  ok('islanded deficit becomes unserved', isl.flows.unserved > 0, isl.flows.unserved.toFixed(1) + ' MW');
}

/* ---------------- invariants over a synthetic week ---------------- */
sec('Invariants over 168 hours');
{
  const hours = [];
  let prev = { gas: 0, coal: 0 }, soc = 50;
  for (let k = 0; k < 168; k++) {
    const hod = k % 24, sun = Math.max(0, Math.sin((hod - 6) / 12 * Math.PI));
    const demand = 60 + 30 * Math.sin((hod - 4) / 24 * 2 * Math.PI) + 20 * (hod >= 17 && hod <= 21 ? 1 : 0);
    const r = SIM.dispatchHour(base(), {
      demand,
      res: { solar: sun * 60, wind: 10 + 15 * Math.random(), hydro: 8 },
      thermal: { gasMax: 50, gasMinFrac: 0.4, coalMax: 40, coalMinFrac: 0.5, heatDemand: 25 },
      storage: { soc, cap: 100, power: 50 }, prev, v2g: 0,
    });
    prev = r.next; soc = r.soc;
    hours.push({ ...r.flows, demand, soc });
  }
  const inv = SIM.invariants(hours, { bessCap: 100 });
  for (const i of inv) ok(i.name, i.ok, i.detail);
  ok('unserved is a real (non-negative) flow', hours.every(h => h.unserved >= 0));
}

console.log(`\n${pass} passed, ${fails.length} failed`);
if (fails.length) { console.log('FAILED:\n - ' + fails.join('\n - ')); process.exit(1); }
