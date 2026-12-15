/* GreenShift — Level 3 engine: Bulgaria, one full year, hourly.
 * Uses the shared sim-core dispatch so no formula is duplicated.
 */
(function () {
"use strict";
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const fmt = (v, d = 0) => v.toLocaleString('bg-BG', { minimumFractionDigits: d, maximumFractionDigits: d });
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
  mw += st.hpShare / 100 * 2.9e6 * 0.42 * 1.65 / 1000 * clamp((17 - T) / 8, 0.35, 2.2);
  mw += st.hpShare / 100 * 0.35e6 * 0.9 / 1000;
  return mw;
}

/* ---------- simulation ---------- */
function simulate(st) {
  const solarMW = st.solarGW * 1000, windMW = st.windMW;
  const coalCap = coalMW(st), nuc = (2000 + st.smrMW) * 0.85;   // ~85 % капацитетен фактор
  const pshMW = st.psh ? 1239 : 0, pshPump = st.psh ? 1163 : 0;
  const battCap = st.psh ? pshMW * 6 * 0.8 + st.battGWh * 1000 : st.battGWh * 1000;
  const power = (pshPump ? 1163 : 0) + (st.battGWh * 1000 / 2);
  let soc = battCap * 0.5, prev = { gas: 0, coal: 0 };
  const hours = [];
  const ag = { demand: 0, solar: 0, wind: 0, hydro: 0, nuclear: 0, coal: 0, gas: 0,
    batt: 0, imp: 0, exp: 0, unserved: 0, curtail: 0, kg: 0, euro: 0, peakUn: 0, maxRocof: 0 };

  for (let i = 0; i < N; i++) {
    const dunkel = st.dunkel && MONTH_OF[i] <= 2;
    const solar = solarMW * SOLAR[i] * (dunkel ? 0.45 : 1);
    const wind = windMW * SIM.windCF(Math.min(WIND10[i] * 2.2 * (dunkel ? 0.6 : 1), 25));
    const hydro = (st.psh ? 1974 : 3213) * HYDRO_MONTH[MONTH_OF[i]];
    const demand = demandAt(i, st);

    const residual = Math.max(0, demand - nuc);
    const r = SIM.dispatchHour(
      { gridMode: 'sync', importCap: st.impCap, ramps: { gas: 400 * 0.6, coal: Math.max(coalCap * 0.25, 1) } },
      {
        demand: residual,
        res: { solar, wind, hydro },
        thermal: { gasMax: 400, gasMinFrac: 0, coalMax: coalCap, coalMinFrac: 0.3, heatDemand: 0, heatRatio: 0.55 },
        storage: { soc, cap: battCap, power }, prev, v2g: 0
      });
    const f = r.flows; soc = r.soc; prev = r.next;
    f.nuclear = nuc;
    /* exports: sell the surplus instead of curtailing */
    let exp = 0;
    if (st.export && f.curtail > 0) { exp = Math.min(f.curtail, IC_TOTAL); f.curtail -= exp; }
    /* nuclear covers demand in the model, so subtract it before dispatch? -> it is added below */
    const a = SIM.accountHour(f, CO2, PRICE);
    a.kg += nuc * CO2.nuclear;                     // nuclear carbon is small but counted
    a.euro += nuc * PRICE.nuclear;
    a.euro -= exp * PRICE.exp;                     // export revenue

    ag.demand += demand; ag.solar += f.solar; ag.wind += f.wind; ag.hydro += f.hydro;
    ag.nuclear += nuc; ag.coal += f.coal; ag.gas += f.gas; ag.batt += Math.max(f.batt, 0);
    ag.imp += f.imp; ag.exp += exp; ag.unserved += f.unserved; ag.curtail += f.curtail;
    ag.kg += a.kg; ag.euro += a.euro; ag.peakUn = Math.max(ag.peakUn, f.unserved);

    const syncMW = f.gas + f.coal + f.hydro;
    const Heq = (f.hydro * 3 + f.gas * 5 + f.coal * 6 + nuc * 6) / MEAN_MW;
    const rocof = clamp(1000 * 50 / (2 * Math.max(Heq, 0.05) * MEAN_MW), 0, 20); // loss of one 1000 MW Kozloduy unit
    ag.maxRocof = Math.max(ag.maxRocof, rocof);

    hours.push({ i, hod: i % 24, mo: MONTH_OF[i], demand, solar, wind, hydro, nuclear: nuc,
      coal: f.coal, gas: f.gas, batt: f.batt, imp: f.imp, exp, unserved: f.unserved,
      curtail: f.curtail, soc, rocof, kg: a.kg, euro: a.euro });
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
  return {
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
const EN = { co2: 'CO₂ intensity', res: 'RES share', nuc: 'Nuclear', unserved: 'Unserved',
  cost: 'Cost', coal: 'Coal / year', trade: 'Exports / imports', rocof: 'RoCoF (islanded)',
  pm: 'Air PM2.5', land: 'Land (ha)', water: 'Water (m³)', waste: 'Nuclear waste (t)',
  lDemand: 'Demand', lCoal: 'Coal', lGas: 'Gas', lHydro: 'Hydro', lWind: 'Wind',
  lBatt: 'PSH/batteries', lTrade: 'Exports', grid: 'Grid & policy', build: 'Buildout',
  scenario: 'Scenario', missions: 'Missions', presets: 'Ready scenarios',
  exportLabel: 'Export surplus', dunkelLabel: 'Winter dark doldrums', pshLabel: 'PSH (pump/turbine)',
  pin: '📌 Pin this', cmpHint: 'Pin a configuration, then change something — you will see the delta.',
  monthTitle: 'Year — monthly generation (TWh)', weekTitle: 'Sample week — January (MW)',
  year: 'Simulated year', exitYear: 'Coal exit year', impCap: 'Import cap', hpShare: 'Heat pumps',
  solarGW: 'Solar', windMW: 'Wind', battGWh: 'Batteries', smrMW: 'New nuclear (SMR)' };
let lang = 'bg';

/* ---------- tooltips ---------- */
const TIPS = {
  bg: {
    co2: 'Грамове CO₂ на доставен kWh. Въглища 1000, газ 400, внос 275, ядрена 12, слънце 45, вятър 11, хидро 24.',
    res: 'Дял на слънце+вятър+хидро в доставената енергия. Ядрената е нисковъглеродна, но не е ВЕИ.',
    nuc: 'Козлодуй 2 × 1000 MW. Ядрената дава ~38 % от тока и нулева инерционна загуба — тя е гръбнакът.',
    unserved: 'Енергия, която никой източник не е доставил. Пикът (MW) решава дали релетата изключват.',
    cost: 'Гориво/LCOE + CO₂ × 80 €/t + внос 120 €/MWh − износ 60 €/MWh + санкция 2000 €/MWh за недостиг.',
    coal: 'Колко въглищна енергия е произведена за годината и колко MW въглищни мощности са останали при избрания график.',
    trade: 'Износът е активен избор: продаваш излишъка на 60 €/MWh вместо да го отрежеш. Вносът е до лимита.',
    rocof: 'RoCoF при загуба на един блок на Козлодуй (1000 MW) в островен режим: ΔP·50/(2·H·S_base).',
    pmF: 'PM2.5 индекс = 2,2 × средни въглищни MW + 0,35 × средни газови MW. Вносът не замърсява тук.',
    landF: 'Земя = 1,8 ha/MW солар + 1,2 ha/MW вятър.',
    waterF: 'Вода = 1,8 m³/MWh въглища + 0,7 газ (охлаждане).',
    waste: 'Високоактивни отпадъци ≈ 0,6 t на TWh ядрена енергия — малък обем, дълъг живот.',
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
    preset4: '100 % ВЕИ опит: 20 GW солар, 6 GW вятър, 20 GWh батерии, без газ и въглища.'
  },
  en: {
    co2: 'Grams of CO₂ per kWh delivered. Coal 1000, gas 400, imports 275, nuclear 12, solar 45, wind 11, hydro 24.',
    res: 'Solar+wind+hydro share of delivered energy. Nuclear is low-carbon but not renewable.',
    nuc: 'Kozloduy 2 × 1000 MW. Nuclear supplies ~38 % of electricity and is the backbone.',
    unserved: 'Energy no source delivered. The peak (MW) decides whether relays trip.',
    cost: 'Fuel/LCOE + CO₂ × 80 €/t + imports 120 − exports 60 + 2000 €/MWh unserved penalty.',
    coal: 'Coal energy produced this year and how much coal capacity is still online under the schedule.',
    trade: 'Exports are an active choice: sell surplus at 60 €/MWh instead of curtailing it.',
    rocof: 'Islanded RoCoF after losing one Kozloduy unit (1000 MW): ΔP·50/(2·H·S_base).',
    pmF: 'PM2.5 index = 2.2 × mean coal MW + 0.35 × mean gas MW. Imports do not pollute here.',
    landF: 'Land = 1.8 ha/MW solar + 1.2 ha/MW wind.',
    waterF: 'Water = 1.8 m³/MWh coal + 0.7 gas (cooling).',
    waste: 'High-level waste ≈ 0.6 t per TWh of nuclear energy — small volume, long life.',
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
    preset4: '100 % RES attempt: 20 GW solar, 6 GW wind, 20 GWh storage, no gas, no coal.'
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
let markerEls = {};
function buildMap() {
  $('#bgOutline').setAttribute('d', window.BG_MAP.path);
  const P = (lo, la) => window.BG_MAP.px(lo, la), mk = $('#bgMarkers'), lb = $('#bgLabels'), lk = $('#bgLinks');
  const add = (p, type) => {
    const [x, y] = P(p.lon, p.lat), r = 3 + Math.sqrt(p.mw || p.mwh || 50) * 0.55;
    const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    c.setAttribute('cx', x); c.setAttribute('cy', y); c.setAttribute('r', Math.min(r, 16));
    c.setAttribute('fill', TYPE_COLOR[type]); c.setAttribute('opacity', 0.9);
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
    const [x, y] = P(lo, la); const t = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    t.setAttribute('x', x); t.setAttribute('y', y - 14); t.setAttribute('text-anchor', 'middle');
    t.textContent = n; lb.appendChild(t);
  });
  BG.interconnectors.forEach(ic => {
    const [x, y] = P(ic.lon, ic.lat); const [cx, cy] = P(25.2, 42.6);
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    line.setAttribute('d', `M${cx} ${cy} L${x} ${y}`); line.setAttribute('data-ic', ic.to);
    lk.appendChild(line);
    const t = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    t.setAttribute('x', x); t.setAttribute('y', y + 4); t.setAttribute('text-anchor', 'middle');
    t.setAttribute('font-size', '9'); t.setAttribute('fill', '#8f7fd0'); t.textContent = ic.to;
    lb.appendChild(t);
  });
}

/* ---------- metrics ---------- */
let RES = null, K = null, hourIdx = 0, pin = null;
function renderMetrics() {
  const st = state;
  $('#mCo2').textContent = fmt(K.co2) + ' g/kWh';
  $('#mCo2').style.color = K.co2 > 250 ? '#ff6b6e' : (K.co2 > 100 ? '#ffb648' : '#3ddc84');
  $('#mCo2Sub').textContent = fmt(K.genTWh, 0) + ' TWh доставено';
  $('#mRes').textContent = fmt(K.res) + ' %';
  $('#mResSub').textContent = fmt(K.curtTWh, 2) + ' TWh отрязано';
  $('#mNuc').textContent = fmt(K.nucPct) + ' %';
  $('#mNucSub').textContent = fmt((2000 + st.smrMW) / 1000, 1) + ' GW мощност';
  $('#mUnserved').textContent = K.unPct < 0.05 ? '0 %' : fmt(K.unPct, 2) + ' %';
  $('#mUnserved').style.color = K.unPct > 1 ? '#ff6b6e' : (K.unPct > 0.1 ? '#ffb648' : '');
  $('#mUnservedSub').textContent = `пик ${fmt(K.peakUn, 0)} MW · ${fmt(K.unTWh, 2)} TWh`;
  $('#mCost').textContent = fmt(K.cost) + ' €/MWh';
  $('#mCoal').textContent = fmt(K.coalTWh, 1) + ' TWh';
  $('#mCoalSub').textContent = fmt(K.coalMW, 0) + ' MW в експлоатация';
  $('#mTrade').textContent = fmt(K.expTWh, 1) + ' / ' + fmt(K.impTWh, 1) + ' TWh';
  $('#mTradeSub').textContent = (K.tradeBal >= 0 ? '+' : '') + fmt(K.tradeBal, 1) + ' TWh нетно';
  $('#mRocof').textContent = fmt(K.rocof, 2) + ' Hz/s';
  $('#mRocof').style.color = K.rocof > 1.5 ? '#ff6b6e' : (K.rocof > 0.8 ? '#ffb648' : '#3ddc84');
  $('#mRocofSub').textContent = 'S ' + fmt(MEAN_MW, 0) + ' MW · загуба 1000 MW';
  $('#mPm').textContent = fmt(K.dust, 0) + ' t';
  $('#mLand').textContent = fmt(K.land, 0) + ' ha';
  $('#mWater').textContent = fmt(K.water, 0) + ' m³';
  $('#mWaste').textContent = fmt(K.waste, 1) + ' t';
  if (pin) renderCompare();
}

function renderMissions() {
  const ms = [
    { ok: K.unPct < 0.5, t: lang === 'bg' ? 'Без недостиг (< 0,5 %)' : 'No unserved energy (< 0.5 %)' },
    { ok: K.co2 < 100, t: lang === 'bg' ? 'Под 100 g CO₂/kWh' : 'Under 100 g CO₂/kWh' },
    { ok: state.exitYear <= 2035 && K.coalTWh < 0.05, t: lang === 'bg' ? 'Изход от въглищата до 2035' : 'Coal exit by 2035' }
  ];
  $('#missions').innerHTML = ms.map(m => `<div class="mrow ${m.ok ? 'ok' : 'no'}"><span class="mchk">${m.ok ? '✓' : '○'}</span>${m.t}</div>`).join('');
}

function renderCompare() {
  const body = $('#cmpBody');
  if (!pin) { body.textContent = lang === 'bg' ? 'Натисни 📌, за да запомниш базова линия.' : 'Hit 📌 to pin a baseline.'; return; }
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
  });
  $$('#bgLinks path').forEach(p => p.setAttribute('opacity', h.imp > 50 ? '0.75' : '0.25'));
  $('#lDem').textContent = fmt(h.demand); $('#lNuc').textContent = fmt(h.nuclear);
  $('#lCoal').textContent = fmt(h.coal); $('#lGas').textContent = fmt(h.gas);
  $('#lHydro').textContent = fmt(h.hydro); $('#lPv').textContent = fmt(h.solar);
  $('#lWind').textContent = fmt(h.wind); $('#lBatt').textContent = fmt(h.batt);
  $('#lExp').textContent = fmt(h.exp);
  const d = new Date(Date.UTC(2020, 0, 1) + h.i * 3600e3);
  $('#nowDate').textContent = `${d.getUTCDate()}.${String(d.getUTCMonth() + 1).padStart(2, '0')}.2020`;
  $('#nowHod').textContent = String(h.hod).padStart(2, '0') + ':00';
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
    const t = el('text', { x: PL - 6, y: Y(v) + 3, 'text-anchor': 'end', 'font-size': 9, fill: '#6b7b8c' });
    t.textContent = fmt(v, 1); svg.appendChild(t);
  }
  const base = new Array(12).fill(0);
  SERIES.forEach(([k, col]) => {
    const pts = tot.map((t, m) => { const v0 = base[m], v1 = v0 + t[k] / 1e6; base[m] = v1;
      return [X(m), Y(v1), Y(v0)]; });
    const d = 'M' + pts.map(p => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join('L')
      + 'L' + pts.slice().reverse().map(p => `${p[0].toFixed(1)} ${p[2].toFixed(1)}`).join('L') + 'Z';
    svg.appendChild(el('path', { d, fill: col, opacity: 0.75 }));
  });
  ['Я','Ф','М','А','М','Ю','Ю','А','С','О','Н','Д'].forEach((m, i) => {
    const t = el('text', { x: X(i), y: H - 6, 'text-anchor': 'middle', 'font-size': 9, fill: '#6b7b8c' });
    t.textContent = m; svg.appendChild(t);
  });
  $('#monthLegend').innerHTML = SERIES.map(([k, c]) =>
    `<span class="lg" style="color:${c}">■ ${labels()[k]}</span>`).join('');
}
function renderWeekChart() {
  const svg = $('#weekChart'), W = 900, H = 200, PL = 46, PB = 22;
  svg.innerHTML = '';
  const start = 7 * 24, len = 168;
  const seg = RES.hours.slice(start, start + len);
  const ymax = Math.ceil(Math.max(...seg.map(h => h.demand)) * 1.1 / 100) * 100;
  const X = k => PL + (W - PL - 10) * k / (len - 1), Y = v => H - PB - (H - PB - 12) * v / ymax;
  for (let g = 0; g <= 3; g++) { const v = ymax * g / 3;
    svg.appendChild(el('line', { x1: PL, y1: Y(v), x2: W - 10, y2: Y(v), stroke: '#223040' }));
    const t = el('text', { x: PL - 6, y: Y(v) + 3, 'text-anchor': 'end', 'font-size': 9, fill: '#6b7b8c' });
    t.textContent = fmt(v); svg.appendChild(t); }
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
    `<span class="lg" style="color:${c}">■ ${labels()[k]}</span>`).join('') +
    `<span class="lg" style="color:#fff">-- ${labels().demand}</span>`;
}
const el = (n, at) => { const e = document.createElementNS('http://www.w3.org/2000/svg', n);
  for (const k in at) e.setAttribute(k, at[k]); return e; };
function labels() { return lang === 'bg'
  ? { solar: 'Слънце', wind: 'Вятър', hydro: 'Хидро', nuclear: 'Ядрена', coal: 'Въглища', gas: 'Газ', imp: 'Внос', demand: 'Товар' }
  : { solar: 'Solar', wind: 'Wind', hydro: 'Hydro', nuclear: 'Nuclear', coal: 'Coal', gas: 'Gas', imp: 'Import', demand: 'Demand' }; }

/* ---------- boot ---------- */
function refresh() {
  RES = simulate(state); K = kpis(RES, state);
  renderMetrics(); renderMissions(); renderMonthChart(); renderWeekChart(); renderScene(hourIdx);
}
function syncUI() {
  $('#sYear').value = state.year; $('#vYear').textContent = state.year;
  $('#sExit').value = state.exitYear; $('#vExit').textContent = state.exitYear;
  $('#sImp').value = state.impCap; $('#vImp').textContent = state.impCap;
  $('#sHp').value = state.hpShare; $('#vHp').textContent = state.hpShare;
  $('#sSolar').value = state.solarGW; $('#vSolar').textContent = state.solarGW.toFixed(1);
  $('#sWind').value = state.windMW; $('#vWind').textContent = state.windMW;
  $('#sBatt').value = state.battGWh; $('#vBatt').textContent = state.battGWh.toFixed(1);
  $('#sSmr').value = state.smrMW; $('#vSmr').textContent = state.smrMW;
  $('#tExport').checked = state.export; $('#tDunkel').checked = state.dunkel; $('#tPsh').checked = state.psh;
  $$('.systog').forEach(t => { const i = t.querySelector('input'); if (i) t.classList.toggle('on', i.checked); });
}
const PRESETS = [
  { bg: 'Днес (2025)', en: 'Today (2025)', set: { year: 2025, exitYear: 2038, solarGW: 3.9, windMW: 702, battGWh: 1.4, smrMW: 0, impCap: 2000, hpShare: 15, dunkel: false, export: true, psh: true } },
  { bg: 'Изход 2035', en: 'Exit 2035', set: { year: 2035, exitYear: 2035, solarGW: 8, windMW: 2000, battGWh: 6, smrMW: 0, impCap: 2000, hpShare: 25, dunkel: false, export: true, psh: true } },
  { bg: 'Изход 2030 + SMR', en: 'Exit 2030 + SMR', set: { year: 2030, exitYear: 2030, solarGW: 7, windMW: 1600, battGWh: 5, smrMW: 1000, impCap: 2000, hpShare: 25, dunkel: false, export: true, psh: true } },
  { bg: 'Тъмна тишина', en: 'Dark doldrums', set: { year: 2038, exitYear: 2038, solarGW: 6, windMW: 1500, battGWh: 4, smrMW: 0, impCap: 1500, hpShare: 30, dunkel: true, export: true, psh: true } },
  { bg: '100% ВЕИ + склад', en: '100% RES + storage', set: { year: 2040, exitYear: 2035, solarGW: 20, windMW: 6000, battGWh: 20, smrMW: 0, impCap: 0, hpShare: 20, dunkel: false, export: true, psh: true } }
];
function applyPreset(i) {
  Object.assign(state, PRESETS[i].set); syncUI(); refresh();
  $('#presetDesc').textContent = tipsFor(lang)['preset' + i];
}

function boot() {
  tipEl = $('#tip'); buildMap(); syncUI(); refresh();
  const bind = (id, key, lab, fixed) => {
    const inp = $('#' + id);
    inp.addEventListener('input', () => {
      state[key] = fixed != null ? +inp.value : +inp.value;
      if (lab) $('#' + lab).textContent = (key === 'solarGW' || key === 'battGWh') ? (+inp.value).toFixed(1) : inp.value;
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
    $('#playBtn').textContent = on ? '❚❚' : '▶';
    if (on) playLoop();
  });
  $('#btnPin').addEventListener('click', () => {
    pin = { co2: K.co2, cost: K.cost, res: K.res, un: K.unPct }; renderCompare();
  });
  $('#langBtn').addEventListener('click', () => {
    lang = lang === 'bg' ? 'en' : 'bg'; $('#langBtn').textContent = lang === 'bg' ? 'EN' : 'BG';
    $$('[data-k]').forEach(e => { const v = lang === 'bg' ? BGK[e.dataset.k] : EN[e.dataset.k]; if (v != null) e.textContent = v; });
    $$('.presetbtn').forEach((b, i) => b.textContent = lang === 'bg' ? PRESETS[i].bg : PRESETS[i].en);
    document.documentElement.lang = lang; refresh();
  });
  $('#fullBtn').addEventListener('click', () => document.body.classList.toggle('present'));
  $('#exitPresent').addEventListener('click', () => document.body.classList.remove('present'));
  $('#shareBtn').addEventListener('click', () => {
    navigator.clipboard && navigator.clipboard.writeText(location.href);
  });
  $('#helpBtn').addEventListener('click', () => openHelp());
  $('#helpClose').addEventListener('click', () => { $('#helpModal').hidden = true; });
  $('#helpModal').addEventListener('click', e => { if (e.target.id === 'helpModal') $('#helpModal').hidden = true; });
  $$('.info,[data-tip]').forEach(b => {
    b.addEventListener('mouseenter', () => showTip(b)); b.addEventListener('mouseleave', hideTip);
    if (b.classList.contains('info')) b.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); showTip(b); });
  });
  renderCompare();
  window.GS3 = { simulate, state, kpis, refresh, presets: PRESETS, applyPreset,
    set: (k, v) => { state[k] = v; syncUI(); refresh(); },
    setHour: v => { hourIdx = v; $('#scrub').value = String(v); renderScene(v); },
    get result() { return RES; }, get k() { return K; } };
}
let playing = false, raf = null;
function playLoop() {
  if (raf) cancelAnimationFrame(raf);
  let t0 = performance.now(), acc = 0;
  const step = ts => {
    acc += (ts - t0) / 1000; t0 = ts;
    if (acc > 0.12) { acc = 0; hourIdx = (hourIdx + 24) % N; $('#scrub').value = hourIdx; renderScene(hourIdx); }
    if ($('#playBtn').textContent === '❚❚') raf = requestAnimationFrame(step);
  };
  raf = requestAnimationFrame(step);
}
function openHelp() {
  $('#helpBody').innerHTML = lang === 'bg' ? `
    <h3>Какво е това</h3><p>България, една пълна година, часова стъпка. Мощностите и централите са реални (2025); диспечингът е общият <b>sim-core</b> модул от Ниво 2.</p>
    <h3>Формули</h3><ul>
      <li><b>Товар</b> = 35,5 TWh/год × сезонност × дневен профил + електрификация (термопомпи, EV).</li>
      <li><b>Въглища</b> = 2 445 MW × clamp((изход − година)/(изход − 2025), 0…1) — линейно изчезване.</li>
      <li><b>Ядрена</b> = 2 000 MW + SMR, постоянна; CO₂ 12 g/kWh.</li>
      <li><b>ПАВЕЦ</b> = 1 239 MW турбини / 1 163 MW помпи, ~6 h склад; зарежда от излишък.</li>
      <li><b>Износ</b> = min(излишък, 4 000 MW), приход 60 €/MWh — активен избор.</li>
      <li><b>RoCoF</b> = 1000·50/(2·H·S_base); H от хидро/газ/въглища/ядрена; S_base = средногодишен товар.</li>
      <li><b>CO₂</b> = Σ(MWh × g/kWh)/доставено; <b>цена</b> = гориво + CO₂×80 €/t + внос − износ + санкция.</li>
    </ul>
    <h3>Опростявания (честно)</h3><ul>
      <li>Ядрената работи без планови ремонти — реалните спирания вдигат цената.</li>
      <li>Няма мрежови ограничения по клонове и няма пазарни игри.</li>
      <li>Хидрологията е месечен коефициент, не реален приток.</li>
    </ul>` : `
    <h3>What this is</h3><p>Bulgaria, one full year, hourly. Capacities and plants are real (2025); dispatch is the shared <b>sim-core</b> module from Level 2.</p>
    <h3>Formulas</h3><ul>
      <li><b>Demand</b> = 35.5 TWh/yr × seasonality × daily shape + electrification.</li>
      <li><b>Coal</b> = 2 445 MW × clamp((exit − year)/(exit − 2025), 0…1).</li>
      <li><b>Nuclear</b> = 2 000 MW + SMR, constant; 12 g/kWh.</li>
      <li><b>PSH</b> = 1 239 MW turbines / 1 163 MW pumps, ~6 h storage.</li>
      <li><b>Exports</b> = min(surplus, 4 000 MW) at 60 €/MWh — an active choice.</li>
      <li><b>RoCoF</b> = 1000·50/(2·H·S_base).</li>
    </ul>
    <h3>Simplifications (honest)</h3><ul>
      <li>Nuclear runs without planned outages.</li>
      <li>No per-line network limits, no market gaming.</li>
      <li>Hydrology is a monthly factor, not real inflow.</li>
    </ul>`;
  $('#helpModal').hidden = false;
}
document.addEventListener('DOMContentLoaded', () => {
  try { boot(); } catch (e) {
    window.__bootErr = (e && e.message ? e.message : String(e)) + ' | ' + ((e.stack || '').split('\n')[1] || '');
    console.error(e);
  }
});
})();
