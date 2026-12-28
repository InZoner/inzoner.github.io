/* GreenShift — Level 3 engine: Bulgaria, one full year, hourly.
 * Uses the shared sim-core dispatch so no formula is duplicated.
 */
(function () {
"use strict";
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
/* G5 number contract: decimal comma, thousands always grouped, U+2212 minus, no "−0" */
const fmt = (v, d = 0) => { if(!Number.isFinite(v))return '—';const k=Math.pow(10,d);if(Math.round(Math.abs(v)*k)===0)v=0;
  return v.toLocaleString('bg-BG',{minimumFractionDigits:d,maximumFractionDigits:d,useGrouping:'always'}).replace(/^-/,'\u2212');};
const tr = (bg, en) => (typeof lang !== 'undefined' && lang === 'en') ? en : bg;   // G5: runtime strings follow the language
const fmtCap = (key, v) => (key === 'year' || key === 'exitYear') ? String(v) : fmt(v, (key === 'solarGW' || key === 'battGWh') ? 1 : 0);
const N = 8760, SIM = window.SIM, BG = window.BG;

/* ---------- PVGIS: mean solar + wind profiles ---------- */
function dec(b64) { const s = atob(b64), a = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); return new Int16Array(a.buffer); }
const CITIES = {}; for (const k in window.PVGIS.cities) { const c = window.PVGIS.cities[k];
  CITIES[k] = { p: dec(c.p), w: dec(c.w), t: dec(c.t) }; }
const SOLAR = new Float64Array(N), WIND10 = new Float64Array(N);
{
  const keys = Object.keys(CITIES);
  for (let i = 0; i < N; i++) {
    let p = 0, w = 0;
    for (const k of keys) { p += CITIES[k].p[i]; w += CITIES[k].w[i]; }
    SOLAR[i] = p / keys.length / 1000;            // kW per kWp
    WIND10[i] = w / keys.length / 10;             // m/s at 10 m
  }
}

/* ---------- constants (sources in data-bg.js) ---------- */
const DEMAND_TWH = 35.5;
const MEAN_MW = DEMAND_TWH * 1e6 / 8760;
const IC_TOTAL = 4000;                            // sum of interconnectors, MW
const CO2 = { solar: 45, wind: 11, hydro: 24, nuclear: 12, coal: 1000, gas: 400, imp: 275 };
const PRICE = { solar: 45, wind: 60, hydro: 55, nuclear: 30, gas: 55, coal: 35,
  imp: 120, exp: 60, unserved: 2000, carbonPerT: 80 };
const SHAPE = [0.74, 0.70, 0.67, 0.66, 0.68, 0.74, 0.84, 0.94, 0.99, 0.95, 0.90, 0.86,
  0.84, 0.84, 0.87, 0.92, 1.00, 1.04, 1.01, 0.96, 0.91, 0.86, 0.80, 0.76];
const SHAPE_MEAN = SHAPE.reduce((a, b) => a + b, 0) / 24;
const HYDRO_MONTH = [0.42, 0.46, 0.62, 0.88, 1.00, 0.92, 0.72, 0.55, 0.44, 0.42, 0.46, 0.50];
const MDAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const MONTH_OF = new Int8Array(N); { let d = 0, m = 0;
  for (let i = 0; i < N; i++) { if (d >= MDAYS[m] * 24) { m++; d = 0; } MONTH_OF[i] = m; d++; } }

const D0 = {
  year: 2030, exitYear: 2038, impCap: 2000, hpShare: 15,
  solarGW: 3.9, windMW: 702, battGWh: 1.4, smrMW: 0,
  export: true, dunkel: false, psh: true
};
const state = Object.assign({}, D0);

/* ---------- coal availability from the exit schedule ---------- */
const COAL_2025 = 2445;
function coalMW(st) {
  const yrs = Math.max(1, st.exitYear - 2025);
  return COAL_2025 * clamp((st.exitYear - st.year) / yrs, 0, 1);
}

/* ---------- demand ---------- */
function demandAt(i, st) {
  const doy = Math.floor(i / 24);
  const seasonal = 1 + 0.17 * Math.cos(2 * Math.PI * (doy - 12) / 365)
    + 0.05 * Math.cos(4 * Math.PI * (doy - 200) / 365);
  const T = CITIES.lovech.t[i] / 10;
  let mw = MEAN_MW * seasonal * (SHAPE[i % 24] / SHAPE_MEAN);
  /* electrification of heat and transport */
  mw += st.hpShare / 100 * 2.9e6 * 0.42 * 1.65 / 1000 * clamp((17 - T) / 8, 0, 2.2);
  mw += st.hpShare / 100 * 0.35e6 * 0.9 / 1000;
  return mw;
}

/* ---------- simulation ---------- */
const PSH_H = 6;                                        // часове на пълен басейн
const pshCapMWh = st => (st.psh ? 1239 * PSH_H * 0.75 : 0);
const battCapMWh = st => st.battGWh * 1000;

/* ядрена: ремонти, минимален товар, рампа */
function nuclearAvail(st, mo) {
  const outage = mo >= 4 && mo <= 7;                    // май–август: един блок на Козлодуй в ремонт
  const base = (outage ? 1000 : 2000) * 0.90;
  return { cap: base + st.smrMW * 0.92,
    minLoad: base * 0.80 + st.smrMW * 0.92 * 0.40,
    ramp: 0.15 * 2000 + 0.30 * st.smrMW, outage };
}
function coalStatus(st) {
  const cap = coalMW(st);
  if (cap <= 0.01) return { retired: true, cap: 0,
    bg: `въглищата са извън експлоатация (${st.year} ≥ ${st.exitYear})`,
    en: `coal is phased out (${st.year} ≥ ${st.exitYear})` };
  return { retired: false, cap,
    bg: `${fmt(cap, 0)} MW остават до ${st.exitYear}`,
    en: `${fmt(cap, 0)} MW still online until ${st.exitYear}` };
}

function simulate(st) {
  const solarMW = st.solarGW * 1000, coalCap = coalMW(st);
  const battPower = Math.min(4000, Math.max(300, st.battGWh * 1000 / 2));   // реалистичен таван на мощността
  let socP = pshCapMWh(st) * 0.5, socB = battCapMWh(st) * 0.5;
  let prev = { gas: 0, coal: 0 }, prevNuc = nuclearAvail(st, 0).cap * 0.9;
  const hours = [];
  const ag = { demand: 0, solar: 0, wind: 0, hydro: 0, nuclear: 0, coal: 0, gas: 0,
    batt: 0, psh: 0, imp: 0, exp: 0, unserved: 0, curtail: 0, kg: 0, euro: 0,
    peakUn: 0, maxRocof: 0, nucSurplus: 0 };

  for (let i = 0; i < N; i++) {
    const mo = MONTH_OF[i];
    const dunkel = st.dunkel && mo <= 2;
    const solar = solarMW * SOLAR[i] * (dunkel ? 0.45 : 1);
    const wind = st.windMW * SIM.windCF(Math.min(WIND10[i] * 2.2 * (dunkel ? 0.6 : 1), 25));
    const hydro = (st.psh ? 1974 : 3213) * HYDRO_MONTH[mo];
    const demand = demandAt(i, st);

    /* ядрена: следва товара, но с ремонти, минимум и рампа */
    const nv = nuclearAvail(st, mo);
    /* базова мощност: работи на номинала си; рампата важи при пускане/спиране */
    let nuc = clamp(nv.cap, prevNuc - nv.ramp, prevNuc + nv.ramp);
    prevNuc = nuc;
    const nucSurplus = Math.max(0, nuc - demand);

    const r = SIM.dispatchHour(
      { gridMode: 'sync', importCap: st.impCap, ramps: { gas: 400 * 0.6, coal: Math.max(coalCap * 0.25, 1) } },
      {
        demand: Math.max(0, demand - nuc),
        res: { solar, wind, hydro },
        thermal: { gasMax: 400, gasMinFrac: 0, coalMax: coalCap, coalMinFrac: 0.3, heatDemand: 0, heatRatio: 0.55 },
        storage: { soc: socP, cap: pshCapMWh(st), power: st.psh ? 1239 : 0, eff: 0.75 },
        battery: battCapMWh(st) > 0 ? { soc: socB, cap: battCapMWh(st), power: battPower, eff: 0.92 } : null,
        prev, v2g: 0
      });
    const f = r.flows; socP = r.soc; socB = r.socF || 0; prev = r.next;

    /* излишък: износ до нетния лимит на връзките, останалото се отрязва */
    let surplus = f.curtail + nucSurplus, exp = 0;
    if (st.export && surplus > 0) {
      exp = Math.min(surplus, Math.max(0, IC_TOTAL - f.imp));
      surplus -= exp;
    }
    ag.nucSurplus += nucSurplus;

    const flows = { solar: f.solar, wind: f.wind, hydro: f.hydro, gas: f.gas, coal: f.coal,
      imp: f.imp, nuclear: nuc, unserved: f.unserved,
      batt: Math.max(f.batt, 0) + Math.max(f.battF || 0, 0) };
    const a = SIM.accountHour(flows, CO2, PRICE);
    a.euro -= exp * PRICE.exp;

    ag.demand += demand; ag.solar += f.solar; ag.wind += f.wind; ag.hydro += f.hydro;
    ag.nuclear += nuc; ag.coal += f.coal; ag.gas += f.gas;
    ag.psh += Math.max(f.batt, 0); ag.batt += Math.max(f.battF || 0, 0);
    ag.imp += f.imp; ag.exp += exp; ag.unserved += f.unserved; ag.curtail += surplus;
    ag.kg += a.kg; ag.euro += a.euro; ag.peakUn = Math.max(ag.peakUn, f.unserved);

    const Heq = (f.hydro * 3 + f.gas * 5 + f.coal * 6 + nuc * 6) / MEAN_MW;
    const rocof = clamp(1000 * 50 / (2 * Math.max(Heq, 0.05) * MEAN_MW), 0, 20);
    ag.maxRocof = Math.max(ag.maxRocof, rocof);

    hours.push({ i, hod: i % 24, mo, demand, solar, wind, hydro, nuclear: nuc,
      coal: f.coal, gas: f.gas, batt: f.batt, battF: f.battF || 0,
      imp: f.imp, exp, unserved: f.unserved, curtail: surplus, soc: socP, socB,
      rocof, kg: a.kg, euro: a.euro, nucOutage: nv.outage });
  }
  return { hours, ag, st };
}

/* ---------- KPIs ---------- */
function kpis(r, st) {
  const a = r.ag;
  const served = a.demand - a.unserved;
  const res = clamp((a.solar + a.wind + a.hydro) / Math.max(served, 1) * 100, 0, 100);
  const nucPct = clamp(a.nuclear / Math.max(served, 1) * 100, 0, 100);
  const coalTWh = a.coal / 1e6, expTWh = a.exp / 1e6, impTWh = a.imp / 1e6;
  const carbonEuro = a.kg / 1000 * PRICE.carbonPerT;
  const carbonShare = carbonEuro / Math.max(a.euro, 1) * 100;
  const cs = coalStatus(st);
  const winterPeak = Math.max(...r.hours.filter(h => h.mo <= 1).map(h => h.demand));
  const summerPeak = Math.max(...r.hours.filter(h => h.mo >= 5 && h.mo <= 7).map(h => h.demand));
  return {
    coalStatus: cs, winterPeak, summerPeak, carbonShare, carbonEuro,
    pshTWh: a.psh / 1e6, battTWh: a.batt / 1e6, nucSurplusTWh: a.nucSurplus / 1e6,
    co2: a.kg / Math.max(served, 1), res, nucPct, coalTWh, expTWh, impTWh,
    unPct: a.unserved / Math.max(a.demand, 1) * 100, unTWh: a.unserved / 1e6, peakUn: a.peakUn,
    cost: a.euro / Math.max(served, 1), rocof: a.maxRocof,
    curtTWh: a.curtail / 1e6, coalMW: coalMW(st), battTWh: a.batt / 1e6,
    genTWh: served / 1e6,
    dust: (a.coal * 0.35 + a.gas * 0.06) / 1000,      // тонове прах (PM прекурсори)
    land: st.solarGW * 1000 * 1.8 + st.windMW * 1.2,  // ha
    water: a.coal * 1.8 + a.gas * 0.7,                // m³
    waste: (a.nuclear / 1e6) * 0.6,          // ≈0.6 t високоактивни на TWh (порядък)
    tradeBal: expTWh - impTWh
  };
}

/* ---------- i18n ---------- */
const BGK = {}; $$('[data-k]').forEach(e => BGK[e.dataset.k] = e.textContent);
const EN = { kNuc: 'Nuclear', kCoal: 'Coal', kHydro: 'Hydro', kSolar: 'Solar', kWind: 'Wind', kBatt: 'Batteries',
  kEnc: 'size = capacity, MW (batteries: MWh) · brightness = current output',
  co2: 'CO₂ intensity', res: 'RES share', nuc: 'Nuclear', unserved: 'Unserved',
  cost: 'Cost', coal: 'Coal / year', trade: 'Exports / imports', rocof: 'RoCoF (islanded)',
  pm: 'Air PM2.5', land: 'Land (ha)', water: 'Water (m³)', waste: 'Nuclear waste (t)',
  lDemand: 'Demand', lCoal: 'Coal', lGas: 'Gas', lHydro: 'Hydro', lWind: 'Wind',
  lBatt: 'PSH/batteries', lTrade: 'Exports', grid: 'Grid & policy', build: 'Buildout',
  scenario: 'Scenario', missions: 'Missions', presets: 'Ready scenarios',
  exportLabel: 'Export surplus', dunkelLabel: 'Winter dark doldrums', pshLabel: 'PSH (pump/turbine)',
  pin: 'Pin this', cmpHint: 'Pin a configuration, then change something — you will see the delta.',
  monthTitle: 'Year — monthly generation (TWh)', weekTitle: 'Sample week — January (MW)',
  year: 'Simulated year', exitYear: 'Coal exit year', impCap: 'Import cap', hpShare: 'Heat pumps',
  solarGW: 'Solar', windMW: 'Wind', battGWh: 'Batteries', smrMW: 'New nuclear (SMR)' };
let lang = 'bg';

/* ---------- tooltips ---------- */
const TIPS = {
  bg: {
    co2: 'CO₂ интензитет = Σ(доставени MWh × g/kWh) / Σ доставени MWh. Коефициенти: въглища 1000, газ 400, внос 275, ядрена 12, слънце 45, вятър 11, хидро 24 g/kWh. Мерна единица: g CO₂ на kWh.',
    res: 'ВЕИ дял = (слънце + вятър + хидро) / доставена енергия × 100, ограничен до 100 %. Ядрената не влиза — тя е нисковъглеродна, но не е ВЕИ.',
    nuc: 'Ядрена = произведена ядрена енергия / доставена × 100. Модел: 2×1000 MW при 90 % готовност, един блок в ремонт май–август, минимум 80 % товар, рампа 15 %/ч. SMR: 92 % готовност, минимум 40 %, рампа 30 %/ч.',
    unserved: 'Недостиг = Σ(товар − доставено). Показваме % от годишния товар, пика в MW и TWh. Причината обикновено е липса на гъвкавост (рампи, батерии, внос), не на енергия.',
    cost: 'Цена = Σ[гориво/LCOE: ядрена 30, солар 45, вятър 60, хидро 55, газ 55, въглища 35 €/MWh] + CO₂(kg)/1000 × 80 €/t CO₂ + внос 120 €/MWh − износ 60 €/MWh + недостиг 2000 €/MWh, разделено на доставените MWh.',
    coal: 'Въглища/година = произведени въглищни MWh. Налична мощност = 2 445 MW × clamp((изход − година)/(изход − 2025), 0…1). Ако година ≥ изход, мощността е 0 MW и това се отбелязва изрично.',
    trade: 'Износ = min(излишък, 4 000 MW − внос) при 60 €/MWh; внос = до зададения лимит при 120 €/MWh; отрязан излишък = каквото остане неизнесено и несъхранено. Нетно = износ − внос.',
    rocof: 'RoCoF (остров) = ΔP·f₀/(2·H·S_base) при ΔP = 1000 MW (загуба на един блок на Козлодуй), f₀ = 50 Hz, S_base = среден годишен товар ≈ 4 050 MW. H идва само от синхронни машини: ядрена (6 s), газ (5 s), въглища (6 s), хидро (3 s). При 100 % ВЕИ + склад H → 0 и RoCoF експлодира.',
    pmF: 'Прах (t/година) = въглищни MWh × 0,35 kg/MWh + газови MWh × 0,06 kg/MWh, разделено на 1000. Вносът не замърсява града, затова не влиза тук, но CO₂ му се брои.',
    landF: 'Земя (ha) = 1,8 × соларни MW + 1,2 × вятърни MW. Ядрената и въглищата ползват съществуващи площадки и не влизат.',
    waterF: 'Вода (m³/година) = въглищни MWh × 1,8 + газови MWh × 0,7 (охлаждане). Хидрото ползва водата, но не я губи.',
    waste: 'Ядрени отпадъци (t) = ядрена енергия (TWh) × 0,6 t/TWh — високоактивни, след преработка. Малък обем, дълъг живот; мащабира се с реално произведения ток, не с мощността.',
    grid: 'Година, график за изход от въглища, лимит на вноса и електрификация на отоплението.',
    build: 'Колко ВЕИ, батерии и нови ядрени мощности строиш до симулираната година.',
    scenario: 'Износът е избор. „Зимна тъмна тишина“ намалява слънцето и вятъра за януари–март.',
    exportTog: 'Продаваш излишъка зад граница (60 €/MWh). Изключи го и виж колко струва отрязването.',
    dunkelTog: 'Януари–март: слънце 45 %, вятър 60 % — когато системата е най-уязвима.',
    pshTog: 'ПАВЕЦ Чаира и Белмекен: 1 239 MW турбини, 1 163 MW помпи, ~6 h склад.',
    year: 'Годината, която симулираш. Въглищата зависят и от графика за изход.',
    exitYear: 'Докога въглищата изчезват линейно. 2038 е официалната цел; 2030 е агресивна.',
    impCap: 'Колко MW можеш да внесеш от съседите (общо ~4 000 MW пренос).',
    hpShare: 'Дял домакинства с термопомпи — вдига зимния товар.',
    solarGW: 'Инсталиран солар в GW (2025: 3,9 GW).',
    windMW: 'Инсталиран вятър в MW (2025: 702 MW).',
    battGWh: 'Батерии в GWh (Ловеч 496 MWh, Бургас 600 MWh, Тенево 260 MWh).',
    smrMW: 'Нови малки модулни реактори — базова мощност без CO₂, но с инерция.',
    missions: 'Три задачи: без недостиг, под 100 g CO₂/kWh, и изход от въглища до 2035.',
    preset0: '2025: 2 000 MW ядрена, 2 445 MW въглища, 3,9 GW солар, 702 MW вятър, без нови.',
    preset1: 'Изход до 2035 с 8 GW солар, 2 GW вятър и 6 GWh батерии — виж дали стига.',
    preset2: 'Изход до 2030 + 1 000 MW SMR: по-бързо, но с нова ядрена мощност.',
    preset3: 'Изход до 2038, но януари–март са тъмни и тихи. Най-тежкият тест.',
    preset4: '100 % ВЕИ опит: 20 GW солар, 6 GW вятър, 20 GWh батерии, без газ и въглища.',
    preset5: 'Зимен пик при внос до 500 MW, 60 % термопомпи, Дункелфлауте. (източник: ENTSO-E Winter Outlook 2025-26)',
    preset6: 'Пролет, обед: 12 GW солар, износ изключен. Излишъкът не може да се изнесе. (източник: entsoemcp.com, отрицателни цени БГ)'
  },
  en: {
    co2: 'CO₂ intensity = Σ(delivered MWh × g/kWh) / Σ delivered MWh. Factors: coal 1000, gas 400, imports 275, nuclear 12, solar 45, wind 11, hydro 24 g/kWh.',
    res: 'RES share = (solar+wind+hydro)/delivered × 100, capped at 100 %. Nuclear is excluded — low-carbon, not renewable.',
    nuc: 'Nuclear share = nuclear energy/delivered × 100. Model: 2×1000 MW at 90 % availability, one unit out May–August, 80 % minimum load, 15 %/h ramp. SMR: 92 % availability, 40 % min, 30 %/h ramp.',
    unserved: 'Unserved = Σ(load − delivered). We show % of annual demand, peak MW and TWh. It is usually a flexibility problem (ramps, storage, imports), not an energy problem.',
    cost: 'Cost = Σ[fuel/LCOE: nuclear 30, solar 45, wind 60, hydro 55, gas 55, coal 35 €/MWh] + CO₂(kg)/1000 × 80 €/t CO₂ + imports 120 − exports 60 + unserved 2000 €/MWh, divided by delivered MWh.',
    coal: 'Coal/year = coal MWh produced. Available capacity = 2445 MW × clamp((exit − year)/(exit − 2025), 0…1). If year ≥ exit the capacity is exactly 0 MW and that is stated explicitly.',
    trade: 'Exports = min(surplus, 4000 MW − imports) at 60 €/MWh; imports up to the cap at 120 €/MWh; curtailed surplus is what remains. Net = exports − imports.',
    rocof: 'Islanded RoCoF = ΔP·f₀/(2·H·S_base) with ΔP = 1000 MW (loss of one Kozloduy unit), f₀ = 50 Hz, S_base = mean annual load ≈ 4050 MW. H comes only from synchronous machines: nuclear 6 s, gas 5 s, coal 6 s, hydro 3 s. At 100 % RES + storage H → 0 and RoCoF explodes.',
    pmF: 'Dust (t/yr) = coal MWh × 0.35 kg/MWh + gas MWh × 0.06 kg/MWh, ÷1000. Imports do not pollute the city so they are excluded here, but their CO₂ is counted.',
    landF: 'Land (ha) = 1.8 × solar MW + 1.2 × wind MW. Nuclear and coal reuse existing sites.',
    waterF: 'Water (m³/yr) = coal MWh × 1.8 + gas MWh × 0.7 (cooling).',
    waste: 'Nuclear waste (t) = nuclear energy (TWh) × 0.6 t/TWh of high-level waste. Small volume, long life; scales with energy actually generated, not capacity.',
    grid: 'Year, coal-exit schedule, import cap and heat electrification.',
    build: 'How much RES, storage and new nuclear you build by the simulated year.',
    scenario: 'Exports are a choice. “Winter dark doldrums” cuts solar and wind in Jan–Mar.',
    exportTog: 'Sell surplus abroad at 60 €/MWh. Switch off to see what curtailment costs.',
    dunkelTog: 'Jan–Mar: solar 45 %, wind 60 % — when the system is most vulnerable.',
    pshTog: 'Chaira and Belmeken PSH: 1239 MW turbines, 1163 MW pumps, ~6 h storage.',
    year: 'The year you simulate. Coal depends on the exit schedule too.',
    exitYear: 'When coal goes to zero linearly. 2038 is the official target; 2030 is aggressive.',
    impCap: 'How many MW you can import (total transfer ~4000 MW).',
    hpShare: 'Share of homes with heat pumps — raises the winter load.',
    solarGW: 'Installed solar in GW (2025: 3.9 GW).',
    windMW: 'Installed wind in MW (2025: 702 MW).',
    battGWh: 'Batteries in GWh (Lovech 496 MWh, Burgas 600 MWh, Tenevo 260 MWh).',
    smrMW: 'New small modular reactors — carbon-free baseload with inertia.',
    missions: 'Three tasks: no unserved energy, under 100 g CO₂/kWh, and a coal exit by 2035.',
    preset0: '2025 fleet: 2000 MW nuclear, 2445 MW coal, 3.9 GW solar, 702 MW wind.',
    preset1: 'Exit by 2035 with 8 GW solar, 2 GW wind, 6 GWh storage — see if it is enough.',
    preset2: 'Exit by 2030 plus 1000 MW SMR: faster, with new nuclear.',
    preset3: 'Exit by 2038 but Jan–Mar are dark and calm. The hardest test.',
    preset4: '100 % RES attempt: 20 GW solar, 6 GW wind, 20 GWh storage, no gas, no coal.',
    preset5: 'Winter peak with imports capped at 500 MW, 60 % heat pumps, Dunkelflaute. (source: ENTSO-E Winter Outlook 2025-26)',
    preset6: 'Spring noon: 12 GW solar, export off. Surplus cannot leave the country. (source: entsoemcp.com, Bulgaria negative prices)'
  }
};
const tipsFor = l => TIPS[l === 'en' ? 'en' : 'bg'];
let tipEl = null;
function showTip(el) {
  const key = el.dataset.tip, t = tipsFor(lang)[key]; if (!t) return;
  tipEl.textContent = t; tipEl.style.display = 'block';
  const r = el.getBoundingClientRect();
  tipEl.style.left = Math.max(8, Math.min(r.left + r.width / 2 - tipEl.offsetWidth / 2, innerWidth - tipEl.offsetWidth - 8)) + 'px';
  tipEl.style.top = (r.bottom + 8 + tipEl.offsetHeight > innerHeight ? r.top - tipEl.offsetHeight - 8 : r.bottom + 8) + 'px';
}
const hideTip = () => { if (tipEl) tipEl.style.display = 'none'; };

/* ---------- map ---------- */
const TYPE_COLOR = { nuclear: '#7c5cff', coal: '#8a8f98', hydro: '#4a90d9', solar: '#ffd166',
  wind: '#4ecdc4', battery: '#2fd27e' };
const GLYPH = { nuclear: 'nuclear-plant', coal: 'coal', hydro: 'hydro-plant', solar: 'solar-farm',
  wind: 'wind-turbine', battery: 'battery-container' };   // D1: It-s-Sam/energy-icons (MIT), vendored in icons.js
let markerEls = {}, linkFlows = {};
function buildMap() {
  $('#bgOutline').setAttribute('d', window.BG_MAP.path);
  document.querySelectorAll('.bgOutlineCopy').forEach(p => p.setAttribute('d', window.BG_MAP.path));   // D1: cast shadow + rim light
  const P = (lo, la) => window.BG_MAP.px(lo, la), mk = $('#bgMarkers'), lb = $('#bgLabels'), lk = $('#bgLinks');
  const add = (p, type) => {
    const [x, y] = P(p.lon, p.lat), r = 3 + Math.sqrt(p.mw || p.mwh || 50) * 0.55;
    const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    c.setAttribute('cx', x); c.setAttribute('cy', y); c.setAttribute('r', Math.min(r, 16));
    c.setAttribute('fill', 'url(#mk-' + type + ')'); c.setAttribute('opacity', 0.9);   // D1: lens-shaded disc
    { const base = Math.min(r, 16), sh = document.createElementNS('http://www.w3.org/2000/svg', 'circle');   // cast shadow
      sh.setAttribute('cx', x + 1.6); sh.setAttribute('cy', y + 2.6); sh.setAttribute('r', base); $('#bgShadows').appendChild(sh);
      if (base >= 9.5) { const u = document.createElementNS('http://www.w3.org/2000/svg', 'use');      // energy-icons glyph
        u.setAttribute('href', '#i-' + GLYPH[type]); u.setAttribute('x', x - 8); u.setAttribute('y', y - 8);
        u.setAttribute('width', 16); u.setAttribute('height', 16); u.setAttribute('color', '#0b1216'); u.setAttribute('opacity', 0.8);
        $('#bgGlyphs').appendChild(u); } }
    c.setAttribute('data-id', p.id); c.setAttribute('data-type', type);
    mk.appendChild(c); markerEls[p.id] = { el: c, p, type, base: Math.min(r, 16) };
  };
  BG.nuclear.forEach(p => add(p, 'nuclear'));
  BG.coal.forEach(p => add(p, 'coal'));
  BG.hydro.forEach(p => add(p, 'hydro'));
  BG.solar.forEach(p => add(p, 'solar'));
  BG.windClusters.forEach(p => add(p, 'wind'));
  BG.batteries.forEach(p => add(p, 'battery'));
  [['АЕЦ Козлодуй', 23.775, 43.746], ['Марица-изток', 25.98, 42.29], ['Чаира', 23.86, 42.16],
   ['София', 23.32, 42.70], ['Бургас', 27.47, 42.50]].forEach(([n, lo, la]) => {
    const [x, y] = P(lo, la);   // D1: HTML label over the map (>= 11 px at every width), not SVG <text>
    GSSceneLabels.add('.bgscene', { x, y: y - 14, text: n, pri: 2 });
  });
  BG.interconnectors.forEach(ic => {
    const [x, y] = P(ic.lon, ic.lat); const [cx, cy] = P(25.2, 42.6);
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    line.setAttribute('d', `M${cx} ${cy} L${x} ${y}`); line.setAttribute('data-ic', ic.to);
    lk.appendChild(line);
    /* A1: cross-border energy = particles on the link (motion kit), not a crawling dash */
    let fg = $('#bgFlows');
    if (!fg) { fg = document.createElementNS('http://www.w3.org/2000/svg', 'g'); fg.id = 'bgFlows'; lk.parentNode.insertBefore(fg, lk.nextSibling); }
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g'); g.setAttribute('class', 'fgrp off'); g.dataset.ic = ic.to; fg.appendChild(g);
    linkFlows[ic.to] = { g, flow: GSMotion.particles(g, `M${cx} ${cy} L${x} ${y}`, { n: 7, r: 2.6, fill: '#c3b5ff', dur: 2.4, spread: 1.2, seed: GSMotion.hash(ic.to) }).flow, rate: null };
    GSSceneLabels.add('.bgscene', { x, y: y + 4, text: ic.to, pri: 1, cls: 'ic' });
  });
}

/* ---------- metrics ---------- */
let RES = null, K = null, hourIdx = 0, pin = null;
function renderMetrics() {
  const st = state;
  $('#mCo2').textContent = fmt(K.co2) + ' g/kWh';
  GSStatus.set($('#mCo2'), K.co2 > 250 ? 'crit' : (K.co2 > 100 ? 'warn' : 'ok'));
  $('#mCo2Sub').textContent = fmt(K.genTWh, 0) + tr(' TWh доставено · зимен пик ', ' TWh delivered · winter peak ') + fmt(K.winterPeak, 0) + ' MW';
  $('#mRes').textContent = fmt(K.res) + ' %';
  $('#mResSub').textContent = fmt(K.curtTWh, 2) + tr(' TWh отрязано', ' TWh curtailed');
  { const curtPct = K.curtTWh / Math.max(K.genTWh * K.res / 100, 1e-6) * 100;   // G3 teaching bands, % of RES
    GSStatus.set($('#mResSub'), curtPct >= 20 ? 'crit' : curtPct >= 5 ? 'warn' : 'ok'); }
  $('#mNuc').textContent = fmt(K.nucPct) + ' %';
  $('#mNucSub').textContent = fmt(K.genTWh * K.nucPct / 100, 0) + ' TWh · 2×' + fmt(1000) + ' MW' + (st.smrMW ? ' + ' + fmt(st.smrMW) + ' MW SMR' : '');
  $('#mUnserved').textContent = K.unPct < 0.05 ? '0 %' : fmt(K.unPct, 2) + ' %';
  GSStatus.set($('#mUnserved'), K.unPct > 1 ? 'crit' : (K.unPct > 0.1 ? 'warn' : 'ok'));
  $('#mUnservedSub').textContent = `${tr('пик', 'peak')} ${fmt(K.peakUn, 0)} MW · ${fmt(K.unTWh, 2)} TWh`;
  $('#mCost').textContent = fmt(K.cost) + ' €/MWh';
  $('#mCostSub').textContent = fmt(K.carbonShare, 0) + tr(' % от цената е CO₂', ' % of the price is CO₂');
  $('#mCoal').textContent = fmt(K.coalTWh, 1) + ' TWh';
  $('#mCoalSub').textContent = lang === 'bg' ? K.coalStatus.bg : K.coalStatus.en;
  GSStatus.set($('#mCoalSub'), K.coalStatus.retired ? 'ok' : 'warn');
  $('#mTrade').textContent = fmt(K.expTWh, 1) + ' / ' + fmt(K.impTWh, 1) + ' TWh';
  $('#mTradeSub').textContent = (K.tradeBal >= 0 ? '+' : '') + fmt(K.tradeBal, 1) + tr(' TWh нетно', ' TWh net');
  $('#mRocof').textContent = fmt(K.rocof, 2) + ' Hz/s';
  GSStatus.set($('#mRocof'), K.rocof > 1.5 ? 'crit' : (K.rocof > 0.8 ? 'warn' : 'ok'));
  $('#mRocofSub').textContent = 'S ' + fmt(MEAN_MW, 0) + ' MW · ' + tr('загуба ', 'loss ') + fmt(1000) + ' MW';
  $('#mPm').textContent = fmt(K.dust, 0) + ' t';
  $('#mLand').textContent = fmt(K.land, 0) + ' ha';
  $('#mWater').textContent = fmt(K.water, 0) + ' m³';
  $('#mWaste').textContent = fmt(K.waste, 1) + ' t';
  renderCompare();   // G5b: also the empty state, so a language switch cannot leave the [data-k] HTML hint behind
}

function renderMissions() {
  const ms = [
    { ok: K.unPct < 0.5, t: lang === 'bg' ? 'Без недостиг (< 0,5 %)' : 'No unserved energy (< 0,5 %)' },
    { ok: K.co2 < 100, t: lang === 'bg' ? 'Под 100 g CO₂/kWh' : 'Under 100 g CO₂/kWh' },
    { ok: state.exitYear <= 2035 && K.coalTWh < 0.05, t: lang === 'bg' ? 'Изход от въглищата до 2035' : 'Coal exit by 2035' }
  ];
  $('#missions').innerHTML = ms.map(m => `<div class="mrow ${m.ok ? 'ok' : 'no'}"><span class="mchk">${m.ok ? '✓' : '○'}</span>${m.t}</div>`).join('');
}

function renderCompare() {
  const body = $('#cmpBody');
  if (!pin) { body.textContent = lang === 'bg' ? 'Натисни „Запомни това“, за да запомниш базова линия.' : 'Hit “Pin this” to pin a baseline.'; return; }
  const d = (cur, base, unit, digits = 0, betterLow = true) => {
    const diff = cur - base;
    if (Math.abs(diff) < Math.pow(10, -digits) / 2) return `<span class="dflat">0 ${unit}</span>`;
    const good = betterLow ? diff < 0 : diff > 0;
    return `<span class="${good ? 'dgood' : 'dbad'}">${diff > 0 ? '+' : ''}${fmt(diff, digits)} ${unit}</span>`;
  };
  body.innerHTML = `<div class="dgrid">
      <span class="dk">CO₂</span>${d(K.co2, pin.co2, 'g/kWh')}
      <span class="dk">${lang === 'bg' ? 'Цена' : 'Cost'}</span>${d(K.cost, pin.cost, '€/MWh', 1)}
      <span class="dk">ВЕИ</span>${d(K.res, pin.res, '%', 0, false)}
      <span class="dk">${lang === 'bg' ? 'Недостиг' : 'Unserved'}</span>${d(K.unPct, pin.un, '%', 2)}
    </div>`;
}

/* ---------- scene live state ---------- */
function renderScene(k) {
  const h = RES.hours[k];
  const P = (lo, la) => window.BG_MAP.px(lo, la);
  const live = { nuclear: h.nuclear, coal: h.coal, hydro: h.hydro, solar: h.solar,
    wind: h.wind, battery: Math.abs(h.batt) };
  const capOf = t => t === 'nuclear' ? (2000 + state.smrMW) : t === 'coal' ? Math.max(K.coalMW, 1)
    : t === 'hydro' ? 1974 : t === 'solar' ? state.solarGW * 1000 : t === 'wind' ? state.windMW
    : 1500;
  Object.values(markerEls).forEach(m => {
    const v = live[m.type] || 0, cf = clamp(v / capOf(m.type), 0, 1);
    const solarCF = m.type === 'solar' ? clamp(h.solar / Math.max(state.solarGW * 1000, 1), 0, 1) : cf;
    m.el.setAttribute('r', String(m.base * (0.75 + 0.45 * (m.type === 'solar' ? solarCF : cf))));
    m.el.setAttribute('opacity', String(0.35 + 0.6 * (m.type === 'solar' ? solarCF : cf)));
    if (m.type === 'battery') m.el.setAttribute('r', String(m.base * (0.9 + 0.35 * clamp(Math.abs(h.battF || 0) / 500, 0, 1))));
  });
  $$('#bgLinks path').forEach(p => {
    const live = h.imp > 50 || (h.exp || 0) > 50;
    p.setAttribute('opacity', live ? '0.8' : h.imp > 1 ? '0.35' : '0.18');
    p.classList.toggle('live', live);            // CSS dash animation, no per-frame JS
    p.style.animationDuration = live ? (2.2 - Math.min(Math.max(h.imp, h.exp || 0) / 4000, 1) * 1.6).toFixed(2) + 's' : '';
    const lf = linkFlows[p.getAttribute('data-ic')];
    if (lf) {   // import flows inward (reverse along centre->border), export outward; speed eased via playbackRate
      const dur = 2.2 - Math.min(Math.max(h.imp, h.exp || 0) / 4000, 1) * 1.6;
      const r = (2.4 / dur) * (h.imp >= (h.exp || 0) ? -1 : 1);
      lf.g.classList.toggle('off', !live);
      if (live && (lf.rate === null || Math.abs(r - lf.rate) > 0.01)) { lf.flow.set(r, lf.rate === null); lf.rate = r; }
    }
  });
  /* палс на батерийните маркери, когато реално работят */
  Object.values(markerEls).forEach(m => {
    if (m.type !== 'battery') return;
    const busy = Math.abs(h.battF || 0) > 0.5;
    m.el.classList.toggle('busy', busy);
    m.el.setAttribute('stroke', busy ? '#2fd27e' : 'none');
    m.el.setAttribute('stroke-width', busy ? '2.5' : '0');
  });
  /* SoC ленти: ПАВЕЦ и батерии поотделно */
  const capP = pshCapMWh(state) || 1, capB = battCapMWh(state) || 1;
  const pctP = clamp(h.soc / capP * 100, 0, 100), pctB = clamp((h.socB || 0) / capB * 100, 0, 100);
  const word = (v, cap) => !cap ? tr('изкл.', 'off') : v > 1 ? tr('разрежда', 'discharging') : v < -1 ? tr('зарежда', 'charging') : tr('в покой', 'idle');
  const stP = word(h.batt, state.psh ? capP : 0), stB = word(h.battF || 0, state.battGWh ? capB : 0);
  $('#fillPsh').style.width = pctP.toFixed(0) + '%';
  /* G3: the bar keeps the node's identity hue; urgency is the --st-* scale on the row + a marked word */
  const depleted = (el) => { const s = document.createElement('span'); s.className = 'st st-crit'; s.textContent = tr('изтощена', 'depleted'); el.append(' · ', s); };
  $('#fillPsh').style.background = TYPE_COLOR.hydro;
  $('#txtPsh').textContent = state.psh
    ? (Math.abs(h.batt) > 1 ? stP + ' ' + fmt(Math.abs(h.batt)) + ' MW' : fmt(pctP) + ' % · ' + tr('в покой', 'idle'))
    : tr('изкл.', 'off');
  if (state.psh && Math.abs(h.batt) > 1 && pctP < 2) depleted($('#txtPsh'));
  $('#fillPsh').closest('.socbar').dataset.st = state.psh ? GSStatus.soc(pctP) : 'ok';
  $('#fillBatt').style.width = pctB.toFixed(0) + '%';
  $('#fillBatt').style.background = TYPE_COLOR.battery;
  const flowB = Math.abs(h.battF || 0) > 1;
  $('#txtBatt').textContent = state.battGWh
    ? (flowB ? stB + ' ' + fmt(Math.abs(h.battF)) + ' MW' + (pctB < 2 ? '' : ' · ' + fmt(pctB) + ' %')
      : fmt(pctB) + ' % · ' + tr('в покой', 'idle'))
    : fmt(0) + ' GWh';
  if (state.battGWh && flowB && pctB < 2) depleted($('#txtBatt'));
  $('#fillBatt').closest('.socbar').dataset.st = state.battGWh ? GSStatus.soc(pctB) : 'ok';
  $('#socbars').classList.toggle('busy', Math.abs(h.batt) > 1 || Math.abs(h.battF || 0) > 1);
  $('#lDem').textContent = fmt(h.demand); $('#lNuc').textContent = fmt(h.nuclear);
  $('#lCoal').textContent = fmt(h.coal); $('#lGas').textContent = fmt(h.gas);
  $('#lHydro').textContent = fmt(h.hydro); $('#lPv').textContent = fmt(h.solar);
  $('#lWind').textContent = fmt(h.wind); $('#lBatt').textContent = fmt(h.batt);
  $('#lExp').textContent = fmt(h.exp);
  const d = new Date(Date.UTC(2020, 0, 1) + h.i * 3600e3);
  $('#nowDate').textContent = `${String(d.getUTCDate()).padStart(2, '0')}.${String(d.getUTCMonth() + 1).padStart(2, '0')}.2020`;
  $('#nowHod').textContent = String(h.hod).padStart(2, '0') + ':00';
  GSClock.set(h.hod, d.getUTCDate(), d.getUTCMonth(), lang);
}

/* ---------- charts ---------- */
const SERIES = [['hydro', '#4a90d9'], ['wind', '#4ecdc4'], ['solar', '#ffd166'],
  ['nuclear', '#7c5cff'], ['coal', '#8a8f98'], ['gas', '#ff8c42'], ['imp', '#b06bd0']];
function renderMonthChart() {
  const svg = $('#monthChart'), W = 900, H = 240, PL = 46, PB = 24;
  svg.innerHTML = '';
  const tot = Array.from({ length: 12 }, () => ({}));
  for (let m = 0; m < 12; m++) for (const [k] of SERIES) tot[m][k] = 0;
  RES.hours.forEach(h => { for (const [k] of SERIES) tot[h.mo][k] += (h[k] || Math.max(h.batt, 0) * 0) || 0; });
  const peak = Math.max(...tot.map(t => SERIES.reduce((a, [k]) => a + t[k], 0))) / 1e6;
  const ymax = Math.ceil(peak * 1.08);
  const X = m => PL + (W - PL - 10) * m / 11.5, Y = v => H - PB - (H - PB - 12) * v / ymax;
  for (let g = 0; g <= 3; g++) {
    const v = ymax * g / 3;
    svg.appendChild(el('line', { x1: PL, y1: Y(v), x2: W - 10, y2: Y(v), stroke: '#223040' }));
  }
  const base = new Array(12).fill(0);
  SERIES.forEach(([k, col]) => {
    const pts = tot.map((t, m) => { const v0 = base[m], v1 = v0 + t[k] / 1e6; base[m] = v1;
      return [X(m), Y(v1), Y(v0)]; });
    const d = 'M' + pts.map(p => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join('L')
      + 'L' + pts.slice().reverse().map(p => `${p[0].toFixed(1)} ${p[2].toFixed(1)}`).join('L') + 'Z';
    svg.appendChild(el('path', { d, fill: col, opacity: 0.75 }));
  });
  // G3: tick values on the existing 4 gridlines + month initials, as HTML (12px at every width)
  { const tv = [0, 1, 2, 3].map(g => ymax * g / 3), tl = GSAxis.tickLabels(tv, 'TWh');
    const mn = lang === 'bg' ? ['Я','Ф','М','А','М','Ю','Ю','А','С','О','Н','Д'] : ['J','F','M','A','M','J','J','A','S','O','N','D'];
    GSAxis.set(svg, { W, H, y: tv.map((v, g) => [Y(v), tl[g], g === 0 || g === 3]), x: mn.map((m, i) => [X(i), m]) }); }
  $('#monthLegend').innerHTML = SERIES.map(([k, c]) =>
    `<span class="lg lgi"><i style="color:${c}">■</i> ${labels()[k]}</span>`).join('');
}
function renderWeekChart() {
  const svg = $('#weekChart'), W = 900, H = 200, PL = 46, PB = 22;
  svg.innerHTML = '';
  const start = 7 * 24, len = 168;
  const seg = RES.hours.slice(start, start + len);
  const ymax = Math.ceil(Math.max(...seg.map(h => h.demand)) * 1.1 / 100) * 100;
  const X = k => PL + (W - PL - 10) * k / (len - 1), Y = v => H - PB - (H - PB - 12) * v / ymax;
  for (let g = 0; g <= 3; g++) { const v = ymax * g / 3;
    svg.appendChild(el('line', { x1: PL, y1: Y(v), x2: W - 10, y2: Y(v), stroke: '#223040' })); }
  { const tv = [0, 1, 2, 3].map(g => ymax * g / 3), tl = GSAxis.tickLabels(tv, 'MW');
    GSAxis.set(svg, { W, H, y: tv.map((v, g) => [Y(v), tl[g], g === 0 || g === 3]) }); }
  const base = new Array(len).fill(0);
  SERIES.forEach(([k, col]) => {
    const pts = seg.map((h, j) => { const v0 = base[j], v1 = v0 + (h[k] || 0); base[j] = v1;
      return [X(j), Y(v1), Y(v0)]; });
    const d = 'M' + pts.map(p => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join('L')
      + 'L' + pts.slice().reverse().map(p => `${p[0].toFixed(1)} ${p[2].toFixed(1)}`).join('L') + 'Z';
    svg.appendChild(el('path', { d, fill: col, opacity: 0.72 }));
  });
  const dl = 'M' + seg.map((h, j) => `${X(j).toFixed(1)} ${Y(h.demand).toFixed(1)}`).join('L');
  svg.appendChild(el('path', { d: dl, fill: 'none', stroke: '#fff', 'stroke-width': 1.5, 'stroke-dasharray': '5 4', opacity: 0.8 }));
  $('#weekLegend').innerHTML = SERIES.map(([k, c]) =>
    `<span class="lg lgi"><i style="color:${c}">■</i> ${labels()[k]}</span>`).join('') +
    `<span class="lg" style="color:#fff">-- ${labels().demand}</span>`;
}
const el = (n, at) => { const e = document.createElementNS('http://www.w3.org/2000/svg', n);
  for (const k in at) e.setAttribute(k, at[k]); return e; };
function labels() { return lang === 'bg'
  ? { solar: 'Слънце', wind: 'Вятър', hydro: 'Хидро', nuclear: 'Ядрена', coal: 'Въглища', gas: 'Газ', imp: 'Внос', demand: 'Товар' }
  : { solar: 'Solar', wind: 'Wind', hydro: 'Hydro', nuclear: 'Nuclear', coal: 'Coal', gas: 'Gas', imp: 'Import', demand: 'Demand' }; }

/* ---------- сравнение на запазени сценарии (PLEXOS/HOMER-стил) ---------- */
const RUN_MAX = 6, RUN_KEY = 'gs3runs';
// [ключ в kpis, заглавие bg, заглавие en, форматиране, посока: low = по-добро е по-ниско]
const RUN_COLS = [
  ['co2', 'CO₂ g/kWh', 'CO₂ g/kWh', v => fmt(v, 0), 'low'],
  ['res', 'ВЕИ %', 'RES %', v => fmt(v, 0), 'high'],
  ['unPct', 'Недостиг %', 'Unserved %', v => v < 0.05 ? '0' : fmt(v, 2), 'low'],
  ['cost', 'Цена €/MWh', 'Cost €/MWh', v => fmt(v, 0), 'low'],
  ['impTWh', 'Внос TWh', 'Imports TWh', v => fmt(v, 1), 'low'],
  ['curtTWh', 'Отрязано TWh', 'Curtailed TWh', v => fmt(v, 2), 'low'],
  ['dust', 'PM прах t', 'PM dust t', v => fmt(v, 0), 'low'],
  ['land', 'Земя ha', 'Land ha', v => fmt(v, 0), 'low']
];
let runs = [], lastPreset = null;

function persistRuns() {
  try { localStorage.setItem(RUN_KEY, JSON.stringify(runs)); } catch (e) { /* блокиран localStorage — работим в паметта */ }
}
function loadRunsFromStorage() {
  try {
    const a = JSON.parse(localStorage.getItem(RUN_KEY) || '[]');
    runs = Array.isArray(a) ? a.filter(r => r && r.state && r.k && r.name).slice(-RUN_MAX) : [];
  } catch (e) { runs = []; }
}
function saveRun() {
  const kp = kpis(simulate(state), state);
  const st = Object.assign({}, state);
  const P = lastPreset != null ? PRESETS[lastPreset].set : null;
  const pi = P && Object.keys(P).every(key => st[key] === P[key]) ? lastPreset : -1;
  const n = pi < 0 ? 1 + Math.max(0, ...runs.filter(r => r.preset < 0).map(r => r.n || 0)) : 0;
  const name = pi >= 0 ? { bg: PRESETS[pi].bg, en: PRESETS[pi].en }
    : { bg: 'Собствен ' + n, en: 'Custom ' + n };
  const pick = {};
  RUN_COLS.forEach(c => { pick[c[0]] = kp[c[0]]; });
  runs.push({ preset: pi, n, name, state: st, k: pick });
  while (runs.length > RUN_MAX) runs.shift();
  persistRuns(); renderRuns();
  return runs[runs.length - 1];
}
function loadRun(i) {
  const run = runs[i]; if (!run) return;
  Object.assign(state, run.state);
  lastPreset = run.preset >= 0 ? run.preset : null;
  syncUI(); refresh();
}
function clearRuns() {
  runs = []; persistRuns(); renderRuns();
}
function renderRuns() {
  const bg = lang === 'bg';
  $('#runTitle').textContent = bg ? 'Сравнение на сценарии' : 'Scenario comparison';
  $('#btnSaveRun').textContent = bg ? 'Запази сценария' : 'Save this run';
  $('#btnClearRuns').textContent = bg ? 'Изчисти' : 'Clear';
  $('#runHint').textContent = runs.length ? '' : (bg
    ? 'Запази настройките, промени слайдерите или сценарий и запази отново.'
    : 'Save the settings, change sliders or a preset, then save again.');
  $('#runTable thead').innerHTML = `<tr><th>${bg ? 'Сценарий' : 'Scenario'}</th>` +
    RUN_COLS.map(c => `<th>${bg ? c[1] : c[2]}</th>`).join('') + `<th></th></tr>`;
  const best = {};
  if (runs.length >= 2) RUN_COLS.forEach(c => {
    const vals = runs.map(r => r.k[c[0]]);
    const lo = Math.min(...vals), hi = Math.max(...vals);
    if (lo !== hi) best[c[0]] = c[4] === 'low' ? lo : hi;
  });
  $('#runTable tbody').innerHTML = runs.map((r, i) => {
    const cells = RUN_COLS.map(c => {
      const v = r.k[c[0]], isBest = best[c[0]] !== undefined && v === best[c[0]];
      return `<td class="num${isBest ? ' runbest' : ''}">${c[3](v)}</td>`;
    }).join('');
    return `<tr><td><b>${bg ? r.name.bg : r.name.en}</b><br><small>${r.state.year} · ${bg ? 'изход' : 'exit'} ${r.state.exitYear}</small></td>` +
      `${cells}<td><button class="pbtn small" data-load="${i}">${bg ? 'Зареди' : 'Load'}</button></td></tr>`;
  }).join('');
}
function initRuns() {
  loadRunsFromStorage();
  $('#btnSaveRun').addEventListener('click', () => saveRun());
  $('#btnClearRuns').addEventListener('click', () => clearRuns());
  $('#runTable tbody').addEventListener('click', e => {
    const b = e.target.closest('[data-load]'); if (b) loadRun(+b.dataset.load);
  });
  Object.assign(window.GS3, { saveRun, runs: () => runs.slice(), clearRuns, loadRun });
  renderRuns();
}

/* ---------- boot ---------- */
function refresh() {
  RES = simulate(state); K = kpis(RES, state);
  renderMetrics(); renderMissions(); renderMonthChart(); renderWeekChart(); renderScene(hourIdx);
}
function syncUI() {
  $('#sYear').value = state.year; $('#vYear').textContent = state.year;
  $('#sExit').value = state.exitYear; $('#vExit').textContent = state.exitYear;
  $('#sImp').value = state.impCap; $('#vImp').textContent = fmtCap('impCap', state.impCap);
  $('#sHp').value = state.hpShare; $('#vHp').textContent = fmtCap('hpShare', state.hpShare);
  $('#sSolar').value = state.solarGW; $('#vSolar').textContent = fmtCap('solarGW', state.solarGW);
  $('#sWind').value = state.windMW; $('#vWind').textContent = fmtCap('windMW', state.windMW);
  $('#sBatt').value = state.battGWh; $('#vBatt').textContent = fmtCap('battGWh', state.battGWh);
  $('#sSmr').value = state.smrMW; $('#vSmr').textContent = fmtCap('smrMW', state.smrMW);
  $('#tExport').checked = state.export; $('#tDunkel').checked = state.dunkel; $('#tPsh').checked = state.psh;
  $$('.systog').forEach(t => { const i = t.querySelector('input'); if (i) t.classList.toggle('on', i.checked); });
}
const PRESETS = [
  { bg: 'Днес (2025)', en: 'Today (2025)', set: { year: 2025, exitYear: 2038, solarGW: 3.9, windMW: 702, battGWh: 1.4, smrMW: 0, impCap: 2000, hpShare: 15, dunkel: false, export: true, psh: true } },
  { bg: 'Изход 2035', en: 'Exit 2035', set: { year: 2035, exitYear: 2035, solarGW: 8, windMW: 2000, battGWh: 6, smrMW: 0, impCap: 2000, hpShare: 25, dunkel: false, export: true, psh: true } },
  { bg: 'Изход 2030 + SMR', en: 'Exit 2030 + SMR', set: { year: 2030, exitYear: 2030, solarGW: 7, windMW: 1600, battGWh: 5, smrMW: 1000, impCap: 2000, hpShare: 25, dunkel: false, export: true, psh: true } },
  { bg: 'Тъмна тишина', en: 'Dark doldrums', set: { year: 2038, exitYear: 2038, solarGW: 6, windMW: 1500, battGWh: 4, smrMW: 0, impCap: 1500, hpShare: 30, dunkel: true, export: true, psh: true } },
  { bg: '100% ВЕИ + склад', en: '100% RES + storage', set: { year: 2040, exitYear: 2035, solarGW: 20, windMW: 6000, battGWh: 20, smrMW: 0, impCap: 0, hpShare: 20, dunkel: false, export: true, psh: true } },
  { bg: 'Зимен пик, слаб внос', en: 'Winter peak, weak imports', set: { year: 2030, exitYear: 2038, solarGW: 3.9, windMW: 702, battGWh: 1.4, smrMW: 0, impCap: 500, hpShare: 60, dunkel: true, export: true, psh: true } },
  { bg: 'Пролет, обед, без износ', en: 'Spring noon, no export', set: { year: 2030, exitYear: 2038, solarGW: 12, windMW: 702, battGWh: 1.4, smrMW: 0, impCap: 2000, hpShare: 15, dunkel: false, export: false, psh: true } }
];
function applyPreset(i) {
  Object.assign(state, PRESETS[i].set); lastPreset = i; syncUI(); refresh();
  $('#presetDesc').textContent = tipsFor(lang)['preset' + i];
}

function boot() {
  tipEl = $('#tip'); buildMap(); syncUI(); refresh();
  const bind = (id, key, lab, fixed) => {
    const inp = $('#' + id);
    inp.addEventListener('input', () => {
      state[key] = fixed != null ? +inp.value : +inp.value;
      if (lab) $('#' + lab).textContent = fmtCap(key, +inp.value);
      refresh();
    });
  };
  bind('sYear', 'year', 'vYear'); bind('sExit', 'exitYear', 'vExit'); bind('sImp', 'impCap', 'vImp');
  bind('sHp', 'hpShare', 'vHp'); bind('sSolar', 'solarGW', 'vSolar'); bind('sWind', 'windMW', 'vWind');
  bind('sBatt', 'battGWh', 'vBatt'); bind('sSmr', 'smrMW', 'vSmr');
  [['tExport', 'export'], ['tDunkel', 'dunkel'], ['tPsh', 'psh']].forEach(([id, key]) => {
    $('#' + id).addEventListener('change', e => { state[key] = e.target.checked;
      e.target.closest('.systog').classList.toggle('on', e.target.checked); refresh(); });
  });
  $$('.presetbtn').forEach((b, i) => b.addEventListener('click', () => applyPreset(i)));
  $('#scrub').addEventListener('input', () => { hourIdx = +$('#scrub').value; renderScene(hourIdx); });
  $('#playBtn').addEventListener('click', () => {
    const on = $('#playBtn').textContent === '▶';
    $('#playBtn').textContent = on ? '❚❚' : '▶'; $('#playBtn').classList.toggle('on', on);
    if (on) playLoop();
  });
  $$('.spd').forEach(b => b.addEventListener('click', () => {   // G5: the speed buttons had no handler at all
    speedH = +b.dataset.h; $$('.spd').forEach(x => x.classList.toggle('active', x === b)); }));
  $('#btnPin').addEventListener('click', () => {
    pin = { co2: K.co2, cost: K.cost, res: K.res, un: K.unPct }; renderCompare();
  });
  $('#langBtn').addEventListener('click', () => {
    lang = lang === 'bg' ? 'en' : 'bg'; $('#langBtn').textContent = lang === 'bg' ? 'EN' : 'BG';
    $$('[data-k]').forEach(e => { const v = lang === 'bg' ? BGK[e.dataset.k] : EN[e.dataset.k]; if (v != null) e.textContent = v; });
    $$('.presetbtn').forEach((b, i) => b.textContent = lang === 'bg' ? PRESETS[i].bg : PRESETS[i].en);
    if (lastPreset != null) $('#presetDesc').textContent = tipsFor(lang)['preset' + lastPreset];   // G5: description follows the language
    document.documentElement.lang = lang; refresh(); renderRuns();
  });
  $('#fullBtn').addEventListener('click', () => document.body.classList.toggle('present'));
  $('#exitPresent').addEventListener('click', () => document.body.classList.remove('present'));
  $('#shareBtn').addEventListener('click', () => {
    navigator.clipboard && navigator.clipboard.writeText(location.href).then(() => {
      const t = $('#shareBtn'); t.classList.add('done'); setTimeout(() => t.classList.remove('done'), 1200); });
  });
  $('#helpBtn').addEventListener('click', () => openHelp());
  $('#helpClose').addEventListener('click', () => { $('#helpModal').hidden = true; });
  $('#helpModal').addEventListener('click', e => { if (e.target.id === 'helpModal') $('#helpModal').hidden = true; });
  $$('.info,[data-tip]').forEach(b => {
    b.addEventListener('mouseenter', () => showTip(b)); b.addEventListener('mouseleave', hideTip);
    if (b.classList.contains('info')) b.addEventListener('click', e => {
      e.preventDefault(); e.stopPropagation();
      if (tipEl && tipEl.style.display === 'block' && tipEl.dataset.key === b.dataset.tip) { hideTip(); return; }
      showTip(b); tipEl.dataset.key = b.dataset.tip;      // второ докосване затваря
    });
  });
  renderCompare();
  window.GS3 = { simulate, state, kpis, refresh, presets: PRESETS, applyPreset,
    set: (k, v) => { state[k] = v; syncUI(); refresh(); },
    setHour: v => { hourIdx = v; $('#scrub').value = String(v); renderScene(v); },
    get result() { return RES; }, get k() { return K; } };
  initRuns();
  GSMotion.watchNumbers('.metrics .mval, .metrics .msub, .metrics .mdelta, .live b, .socbar b');
}
let playing = false, raf = null, speedH = 24;   // G5: hours advanced per 0.12 s tick, set by the speed buttons
function playLoop() {
  if (raf) cancelAnimationFrame(raf);
  let t0 = performance.now(), acc = 0;
  const step = ts => {
    acc += (ts - t0) / 1000; t0 = ts;
    if (acc > 0.12) { acc = 0; hourIdx = (hourIdx + speedH) % N; $('#scrub').value = hourIdx; renderScene(hourIdx); }
    if ($('#playBtn').textContent === '❚❚') raf = requestAnimationFrame(step);
  };
  raf = requestAnimationFrame(step);
}
function openHelp() {
  const cs = coalStatus(state);
  const presetRows = PRESETS.map((p, k) => {
    const x = p.set;
    return `<tr><td>${lang === 'bg' ? p.bg : p.en}</td>
      <td>${x.year} / ${x.exitYear}</td><td>${x.solarGW} / ${x.windMW}</td>
      <td>${x.battGWh} GWh${x.smrMW ? ' · ' + x.smrMW + ' MW SMR' : ''}</td>
      <td>${x.dunkel ? (lang === 'bg' ? 'да' : 'yes') : '—'}</td></tr>`;
  }).join('');
  $('#helpBody').innerHTML = (lang === 'bg' ? `
    <h3>Какво е това</h3><p>България, една пълна година, часова стъпка. Мощностите и централите са реални (2025); диспечингът е общият <b>sim-core</b> модул.</p>
    <h3>Формули</h3><ul>
      <li><b>Товар</b> = 35,5 TWh/год × сезонност × дневен профил + термопомпи (растат със студа) + EV. Зимният пик е изписан до CO₂ картата.</li>
      <li><b>Въглища</b> = 2 445 MW × clamp((изход − година)/(изход − 2025), 0…1); при година ≥ изход мощността е <b>точно 0 MW</b> и това е изписано под картата.</li>
      <li><b>Ядрена</b> = 2×1000 MW при 90 % готовност, един блок в ремонт май–август, минимум 80 % товар, рампа 15 %/ч. <b>SMR</b>: 92 % готовност, минимум 40 %, рампа 30 %/ч. Ядрената не е безкрайно гъвкава — излишъкът ѝ се изнася или отрязва.</li>
      <li><b>ПАВЕЦ</b> = 1 239 MW турбини, 6 h басейн (≈5 576 MWh), кръгова ефективност <b>75 %</b> — работи на часове и месеци.</li>
      <li><b>Батерии</b> = отделен бърз пул, кръгова ефективност <b>92 %</b>, разряд ≤ 2 h — отговаря първи на недостиг и поема първи излишъка.</li>
      <li><b>Износ</b> = min(излишък, 4 000 MW − внос) при 60 €/MWh; <b>внос</b> ≤ зададения лимит при 120 €/MWh; остатъкът е <b>отрязан излишък</b>.</li>
      <li><b>RoCoF (остров)</b> = 1 000 MW · 50 / (2 · H · S_base), S_base ≈ 4 050 MW (среден годишен товар). H само от синхронни машини: ядрена 6 s, газ 5, въглища 6, хидро 3. При 100 % ВЕИ + склад H → 0.</li>
      <li><b>CO₂</b> = Σ(MWh × g/kWh)/доставено; <b>цена</b> = гориво (ядрена 30, солар 45, вятър 60, хидро 55, газ 55, въглища 35 €/MWh) + CO₂×80 €/t CO₂ + внос − износ + 2000 €/MWh недостиг.</li>
      <li><b>Прах</b> = въглищни MWh × 0,35 + газови × 0,06 kg/MWh (÷1000 → t). <b>Земя</b> = 1,8 ha/MW солар + 1,2 вятър. <b>Вода</b> = 1,8 m³/MWh въглища + 0,7 газ. <b>Отпадъци</b> = ядрени TWh × 0,6 t/TWh.</li>
    </ul>
    <h3>Гранични условия на сценариите</h3>
    <table class="modaltable"><thead><tr><th>Сценарий</th><th>година / изход</th><th>солар GW / вятър MW</th><th>склад · SMR</th><th>тъмна тишина</th></tr></thead><tbody>${presetRows}</tbody></table>
    <h3>Опростявания (честно)</h3><ul>
      <li>Няма мрежови ограничения по клонове и няма пазарни игри.</li>
      <li>Хидрологията е месечен коефициент, не реален приток.</li>
      <li>Ядрената работи с един планов ремонт, не с два.</li>
    </ul>` : `
    <h3>What this is</h3><p>Bulgaria, one full year, hourly. Capacities and plants are real (2025); dispatch is the shared <b>sim-core</b> module.</p>
    <h3>Formulas</h3><ul>
      <li><b>Demand</b> = 35.5 TWh/yr × seasonality × daily shape + heat pumps (cold raises it) + EVs.</li>
      <li><b>Coal</b> = 2445 MW × clamp((exit − year)/(exit − 2025), 0…1); year ≥ exit gives exactly 0 MW, stated under the card.</li>
      <li><b>Nuclear</b> = 2×1000 MW at 90 % availability, one unit out May–Aug, 80 % min load, 15 %/h ramp. <b>SMR</b>: 92 %, 40 % min, 30 %/h.</li>
      <li><b>PSH</b> = 1239 MW turbines, 6 h reservoir (~5576 MWh), 75 % round-trip.</li>
      <li><b>Batteries</b> = separate fast pool, 92 % round-trip, ≤2 h discharge.</li>
      <li><b>Exports</b> = min(surplus, 4000 − imports) at 60 €/MWh; remainder is curtailed.</li>
      <li><b>RoCoF</b> = 1000·50/(2·H·S_base), S_base ≈ 4050 MW; H from nuclear/gas/coal/hydro only.</li>
      <li><b>Waste</b> = nuclear TWh × 0.6 t/TWh.</li>
    </ul>
    <h3>Preset boundary conditions</h3>
    <table class="modaltable"><thead><tr><th>Scenario</th><th>year / exit</th><th>solar GW / wind MW</th><th>storage · SMR</th><th>doldrums</th></tr></thead><tbody>${presetRows}</tbody></table>
    <h3>Simplifications (honest)</h3><ul>
      <li>No per-line network limits, no market gaming.</li>
      <li>Hydrology is a monthly factor, not real inflow.</li>
      <li>Nuclear has one planned outage, not two.</li>
    </ul>`);
  $('#helpModal').hidden = false;
}
document.addEventListener('DOMContentLoaded', () => {
  try { boot(); } catch (e) {
    window.__bootErr = (e && e.message ? e.message : String(e)) + ' | ' + ((e.stack || '').split('\n')[1] || '');
    console.error(e);
  }
});
})();
