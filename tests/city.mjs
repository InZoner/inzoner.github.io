#!/usr/bin/env node
/**
 * GreenShift — Level 2 (City) contract tests.
 * Same doctrine as tests/run.mjs: every control must change BOTH a number and the
 * matching visual, plus engine invariants (per-hour energy balance, SoC bounds).
 *
 * Run: npm run test:city      (SITE=https://inzoner.github.io/greenshift for prod)
 */
import { chromium } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8782);
const SITE = process.env.SITE || '';
const CHROME = process.env.CHROME ||
  `${process.env.HOME}/.cache/ms-playwright/chromium-1228/chrome-linux64/chrome`;

const MIME = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8', '.png':'image/png', '.svg':'image/svg+xml' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
  let f = path.join(ROOT, decodeURIComponent(url.pathname));
  if (f.endsWith('/')) f = path.join(f, 'index.html');
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('nf'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(f).pipe(res);
});

let pass = 0; const fails = [];
const ok = (n, c, d = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); }
  else { fails.push(`${n}${d ? ' — ' + d : ''}`); console.log(`  ✗ ${n}${d ? ' — ' + d : ''}`); } };
const section = t => console.log(`\n▸ ${t}`);

let browser, page, errors = [];
let BASE = '';
const WATCHDOG = setTimeout(() => { console.error('\nWATCHDOG 240s'); process.exit(3); }, 240000);
WATCHDOG.unref?.();

async function openPage() {
  if (page) await page.context().close();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1400 } });
  page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  page.setDefaultNavigationTimeout(15000);
  page.on('pageerror', e => errors.push(String(e.message || e)));
  page.on('console', m => { const t = m.text();
    if (m.type() === 'error' && !/Failed to load resource/.test(t)) errors.push('console: ' + t); });
  page.on('response', r => { if (r.status() === 404 && !/favicon\.ico$/.test(r.url())) errors.push('404 ' + r.url()); });
  await page.goto(`${BASE}/city.html?t=${Date.now()}`, { waitUntil: 'load' });
  await page.waitForFunction('window.GS2 && window.GS2.result', null, { timeout: 15000 });
  await page.bringToFront();
  await page.waitForTimeout(200);
}
const settle = (ms = 160) => page.waitForTimeout(ms);

const k = () => page.evaluate(() => {
  const q = window.GS2.k;
  return { un: q.unPct, co2: q.co2, res: q.res, cost: q.cost, rocof: q.maxRocof,
    H: q.inertia, curt: q.curt, imp: q.impPct, pm: q.pm, land: q.land, hh: q.hhBill, shed: q.shedH,
    cycN: q.cycles, arb: q.arb, rocofI: q.rocofI, rocofS: q.rocofS,
    peakUn: q.peakUn, unMWh: q.unMWh, curtMWh: q.curtMWh, lowRes: q.lowResH, reserve: q.heatMWh };
});
const hours = () => page.evaluate(() => window.GS2.result.hours.map(h => ({ ...h })));
const setRange = async (id, v) => { await page.evaluate(([i, val]) => {
  const e = document.getElementById(i); e.value = String(val);
  e.dispatchEvent(new Event('input', { bubbles: true })); }, [id, v]); await settle(); };
const setToggle = async (id, on) => {           // real click, exactly like a user
  const cur = await page.evaluate(i => document.getElementById(i).checked, id);
  if (cur !== on) { await page.click('#' + id); await settle(); } };
const switchState = id => page.evaluate(i => {
  const inp = document.getElementById(i), tile = inp.closest('.systog');
  const sw = tile.querySelector('.sw'), cs = getComputedStyle(sw);
  return { checked: inp.checked, on: tile.classList.contains('on'),
    bg: cs.backgroundColor, knob: parseFloat(getComputedStyle(sw, '::after').left) }; }, id);
const plantToggle = async (key, on) => {         // real click on the tile
  const cur = await page.evaluate(kk => [...document.querySelectorAll('#plantTogs input')]
    .find(x => x.dataset.key === kk).checked, key);
  if (cur !== on) {
    await page.evaluate(kk => { const t = [...document.querySelectorAll('#plantTogs .systog')]
      .find(x => x.querySelector('input').dataset.key === kk); t.scrollIntoView({ block: 'center' }); }, key);
    await settle(120);
    await page.click(`#plantTogs input[data-key="${key}"]`); await settle();
  } };

try {
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'], timeout: 20000 });
  if (!SITE) await new Promise((res, rej) => { server.once('error', rej); server.listen(PORT, '127.0.0.1', res); });
  BASE = SITE || `http://127.0.0.1:${PORT}/greenshift`;

  /* ---------------- boot ---------------- */
  section('Boot & integrity');
  await openPage();
  ok('page title is Level 2', (await page.title()).includes('Ниво 2'), await page.title());
  ok('engine hook present', await page.evaluate(() => typeof window.GS2 === 'object'));
  const H = await hours();
  ok('168 hourly records', H.length === 168, String(H.length));

  /* energy balance every hour */
  const balErr = await page.evaluate(() => {
    let worst = 0;
    for (const h of window.GS2.result.hours) {
      /* batt > 0 = discharge (a source), batt < 0 = charging (a sink); cur = curtailed */
      const supply = h.pv + h.wind + h.hydro + h.gas + h.coal + h.imp + h.v2g + h.arb;
      worst = Math.max(worst, Math.abs(supply + h.batt + h.un - h.cur - h.dem));
    }
    return worst;
  });
  ok('energy balance closes every hour (±0.01 MW)', balErr < 0.01, balErr.toFixed(4) + ' MW');

  const socOK = await page.evaluate(() => {
    const cap = window.GS2.state.bessOn ? window.GS2.state.bessMWh * 0.9 : 0;
    return window.GS2.result.hours.every(h => h.soc >= -1e-9 && h.soc <= cap + 1e-6);
  });
  ok('battery SoC stays within [0, usable capacity]', socOK);

  /* ---------------- generation controls ---------------- */
  section('Generation controls — number AND visual');
  const base = await k();
  await setRange('sPv', 250);
  const pvHi = await k(), hPV = (await hours())[38];
  ok('PV slider raises solar output', hPV.pv > 20, `${hPV.pv.toFixed(0)} MW at 14:00`);
  ok('…and the solar label follows', (await page.textContent('#labSolar')).includes('MW'));
  await page.evaluate(() => window.GS2.setHour(38));   // midday, so the array is producing
  await settle(200);
  ok('…and the panels brighten', await page.evaluate(() =>
    document.querySelector('.pvcell').getAttribute('fill') !== '#1b3a4f'));
  ok('…and RES share rises', pvHi.res > base.res, `${base.res.toFixed(0)}% → ${pvHi.res.toFixed(0)}%`);

  await setRange('sWind', 250);
  const hW = (await hours())[38];
  const spin = await page.evaluate(() => { window.GS2.setHour(38);
    return document.querySelector('#turbines .rotor').style.animation; });
  ok('wind slider raises wind output', hW.wind > 0, `${hW.wind.toFixed(1)} MW`);
  ok('…and turbines spin', /spin/.test(spin || ''), spin || 'none');

  await setRange('sHydro', 20);
  ok('hydro slider raises hydro output', (await hours())[100].hydro > 10,
    (await hours())[100].hydro.toFixed(1) + ' MW');

  await setRange('sPv', 0); await setRange('sWind', 0);
  const gLo = (await hours())[100].gas;
  await setRange('sChp', 100);
  const gHi = (await hours())[100].gas;
  ok('gas CHP slider raises gas output', gHi > gLo + 10,
    `${gLo.toFixed(0)} → ${gHi.toFixed(0)} MW`);

  /* ---------------- coal: the dirty fallback ---------------- */
  section('Coal — the honest trade-off');
  await openPage();
  const beforeCoal = await k();
  await setRange('sCoal', 60);
  const afterCoal = await k();
  ok('coal slider switches the unit on', await page.evaluate(() => window.GS2.state.coalOn));
  ok('coal raises CO₂ intensity', afterCoal.co2 > beforeCoal.co2 + 100,
    `${beforeCoal.co2.toFixed(0)} → ${afterCoal.co2.toFixed(0)} g/kWh`);
  ok('coal raises PM2.5 index', afterCoal.pm > beforeCoal.pm * 1.5,
    `${beforeCoal.pm.toFixed(0)} → ${afterCoal.pm.toFixed(0)}`);
  const smoke = await page.evaluate(() => { window.GS2.setHour(100);
    return Math.max(...[...document.querySelectorAll('#coalSmoke .smk')]
      .map(c => +c.getAttribute('opacity'))); });
  ok('coal stack emits visible smoke', smoke > 0.05, smoke.toFixed(2));
  await setRange('sCoal', 0);
  ok('coal off restores clean CO₂', Math.abs((await k()).co2 - beforeCoal.co2) < 1,
    (await k()).co2.toFixed(0) + ' g/kWh');

  /* ---------------- storage & imports ---------------- */
  section('Storage & imports');
  await setRange('sPv', 250); await setRange('sBess', 300);
  const socMid = (await hours())[38].soc;
  ok('battery charges from midday surplus', socMid > 5, socMid.toFixed(0) + ' MWh');
  const bars = await page.evaluate(() => { window.GS2.setHour(38);
    return [...document.querySelectorAll('#bessBoxes rect[id^=soc]')].map(r => +r.getAttribute('height')); });
  ok('…and the containers visibly fill', Math.max(...bars) > 2, bars.map(b => b.toFixed(1)).join(','));
  await setRange('sImp', 0);
  ok('import cap 0 forces local supply', (await k()).imp < 30, (await k()).imp.toFixed(0) + '%');

  /* the battery must EARN its place — this is what makes the toggle meaningful */
  await openPage();
  const idle = await k();
  ok('battery is idle by default (arbitrage is a discovery, not a default)', idle.cycN < 1,
    idle.cycN.toFixed(1) + ' cycles, ' + idle.arb.toFixed(0) + ' MWh bought');
  ok('an idle battery says why it is idle', /излишък|surplus/.test(await page.textContent('#mCycSub')),
    (await page.textContent('#mCycSub')).slice(0, 40));
  await setToggle('tArb', true);
  const withArb = await k();
  ok('turning arbitrage on buys cheap night power', withArb.arb > 500, withArb.arb.toFixed(0) + ' MWh');
  ok('…and the battery runs real cycles', withArb.cycN > 5, withArb.cycN.toFixed(1) + ' cycles');
  ok('…and visibly cuts system cost', withArb.cost < idle.cost - 1,
    `${idle.cost.toFixed(1)} → ${withArb.cost.toFixed(1)} €/MWh`);
  /* the battery must be VISIBLE, not just counted */
  const vis = await page.evaluate(() => {
    const hrs = window.GS2.result.hours;
    const i = hrs.findIndex(h => Math.abs(h.batt) > 1);
    window.GS2.setHour(i);
    return { i, label: document.getElementById('labBess').textContent,
      busy: document.getElementById('bessG').classList.contains('busy'),
      fill: Math.max(...[...document.querySelectorAll('#bessBoxes rect[id^=soc]')].map(r => +r.getAttribute('height'))) };
  });
  ok('battery animation shows state and fills', /%/.test(vis.label) && (vis.busy || vis.fill > 0),
    JSON.stringify(vis));
  ok('…and the containers pulse while it works', vis.busy, vis.label);
  await plantToggle('bessOn', false);
  const noBess = await k();
  ok('switching the battery off costs even more', noBess.cost > withArb.cost,
    `${withArb.cost.toFixed(1)} → ${noBess.cost.toFixed(1)} €/MWh`);
  ok('…and nothing charges without it', noBess.cycN === 0, String(noBess.cycN));

  /* ---------------- demand side ---------------- */
  section('Demand side');
  await openPage();
  const d0 = (await hours()).reduce((a, h) => a + h.dem, 0);
  await setRange('sHp', 100);
  const d1 = (await hours()).reduce((a, h) => a + h.dem, 0);
  ok('heat pumps raise weekly demand', d1 > d0 * 1.05, `${(d0/1000).toFixed(1)} → ${(d1/1000).toFixed(1)} GWh`);
  await openPage();
  const e0 = (await hours()).reduce((a, h) => a + h.dem, 0);
  await setRange('sEv', 100);
  ok('EVs raise weekly demand', (await hours()).reduce((a, h) => a + h.dem, 0) > e0,
    `${(e0/1000).toFixed(2)} GWh → ${((await hours()).reduce((a,h)=>a+h.dem,0)/1000).toFixed(2)} GWh`);
  await openPage();
  const dr0 = (await hours()).reduce((a, h) => a + (h.hod >= 18 && h.hod < 21 ? h.dem : 0), 0);
  await setToggle('tDr', true);
  const dr1 = (await hours()).reduce((a, h) => a + (h.hod >= 18 && h.hod < 21 ? h.dem : 0), 0);
  ok('peak shaving cuts the 18–21h load', dr1 < dr0 * 0.98, `${(dr0/1000).toFixed(2)} → ${(dr1/1000).toFixed(2)} GWh`);
  await setToggle('tDr', false);
  await plantToggle('hydroOn', false); await plantToggle('chpOn', false);
  await setToggle('tV2g', true); await setRange('sEv', 60);
  ok('V2G turns cars into a source', (await hours()).some(h => h.v2g > 0.1),
    (await hours()).reduce((a, h) => a + h.v2g, 0).toFixed(0) + ' MWh over the week');

  /* ---------------- frequency ---------------- */
  section('Frequency & inertia');
  await openPage();
  const fBase = await k();
  await setToggle('tSyn', true);
  const fSyn = await k();
  ok('synchronous condenser lowers islanded RoCoF', fSyn.rocofI < fBase.rocofI,
    `${fBase.rocofI.toFixed(1)} → ${fSyn.rocofI.toFixed(1)} Hz/s`);
  ok('…and raises inertia constant H', fSyn.H > fBase.H, `${fBase.H.toFixed(1)} → ${fSyn.H.toFixed(1)} s`);
  await setToggle('tSyn', false);
  await plantToggle('chpOn', false); await plantToggle('hydroOn', false);
  const fInv = await k();
  ok('all-inverter system has near-zero inertia', fInv.H < 0.2, fInv.H.toFixed(2) + ' s');
  ok('…and a dangerous islanded RoCoF', fInv.rocofI > 10, fInv.rocofI.toFixed(1) + ' Hz/s');
  ok('…while the interconnected grid stays calm', fInv.rocofS < 0.5, fInv.rocofS.toFixed(3) + ' Hz/s');
  ok('…and cannot meet the load (imports capped)', fInv.un > 1, fInv.un.toFixed(1) + '% unserved');

  /* ---------------- scenarios ---------------- */
  section('Dunkelflaute scenario');
  await openPage();
  await setRange('sPv', 300); await setRange('sWind', 300);
  const mild = await k();
  await setToggle('tDunkel', true);
  const dark = await k();
  ok('dunkelflaute cuts renewable share', dark.res < mild.res * 0.7,
    `${mild.res.toFixed(0)}% → ${dark.res.toFixed(0)}%`);
  ok('…and raises CO₂ (gas/imports take over)', dark.co2 > mild.co2, `${mild.co2.toFixed(0)} → ${dark.co2.toFixed(0)} g/kWh`);

  /* ---------------- missions ---------------- */
  section('Missions');
  await openPage();
  await setRange('sPv', 300); await setRange('sWind', 300);
  await setRange('sBess', 400); await setToggle('tSyn', true);
  const done = await k();
  const ms = await page.evaluate(() => [...document.querySelectorAll('.mrow')]
    .map(r => r.className.includes('ok')));
  ok('maxed-out RES+storage+syncon passes all three missions', ms.every(Boolean),
    JSON.stringify({ un: +done.un.toFixed(2), co2: Math.round(done.co2), res: Math.round(done.res), rocof: +done.rocofI.toFixed(1) }));
  ok('…serving the whole week', done.un < 1);
  ok('…with RES ≥ 40%', done.res >= 40, done.res.toFixed(0) + '%');
  ok('…and islanded RoCoF ≤ 5 Hz/s', done.rocofI <= 5, done.rocofI.toFixed(1) + ' Hz/s');

  /* ---------------- boot state & grid mode ---------------- */
  section('Boot state and grid modes');
  await openPage();
  ok('boots paused on hour 0', await page.evaluate(() =>
    document.getElementById('nowHod').textContent === '00:00'
      && document.getElementById('playBtn').textContent === '▶'),
    await page.textContent('#nowHod'));
  ok('opens on 14 January', (await page.textContent('#nowDate')) === '14.01.2020',
    await page.textContent('#nowDate'));
  const placeholders = await page.evaluate(() =>
    [...document.querySelectorAll('.mval')].filter(e => { const t = e.textContent.trim();
      return t === '—' || t === ''; }).map(e => e.id));
  ok('no KPI is left as a placeholder', placeholders.length === 0, placeholders.join(','));
  ok('baseline is pinned automatically', await page.evaluate(() =>
    document.getElementById('cmpBody').textContent.includes('Запомнено')));
  const gm = await k();
  ok('interconnected grid imports when short', gm.imp > 0, gm.imp.toFixed(0) + '%');
  ok('…and its RoCoF is grid-scale (calm)', gm.rocofS < 0.5, gm.rocofS.toFixed(3) + ' Hz/s');
  await page.click('#gmSeg button[data-mode="island"]'); await settle(260);
  const isl = await k();
  ok('islanding forces imports to zero', isl.imp < 0.01, isl.imp.toFixed(2) + '%');
  ok('…and the islanded RoCoF is displayed', await page.evaluate(() =>
    document.getElementById('mRocofSub').textContent.includes('остров')));
  ok('…and the import slider is disabled', await page.evaluate(() =>
    document.getElementById('sImp').disabled));
  ok('islanding a system built on imports raises unserved energy', isl.un > gm.un,
    `${gm.un.toFixed(1)} → ${isl.un.toFixed(1)} %`);
  ok('islanding removes the import reserve credit (reserve falls)', isl.lowRes > gm.lowRes,
    `${gm.lowRes} → ${isl.lowRes} h under 10 %`);
  await page.click('#gmSeg button[data-mode="sync"]'); await settle(220);

  /* ---------------- heat-led CHP & reserve ---------------- */
  section('Heat-led CHP, temperature and reserve');
  const heatGas = async () => page.evaluate(() => {
    const r = window.GS2.result, a = r.ag;
    return { heat: +window.GS2.k.avgHeatMW.toFixed(1), gas: Math.round(a.gas),
      gasMin: Math.round(Math.min(...r.hours.map(h => h.gas))) }; });
  await page.evaluate(() => window.GS2.applyPreset(window.GS2.presets[1])); await settle(260);
  await page.click('#wxSeg button[data-t="-5"]'); await settle(260);
  const wxCold = await heatGas();
  await page.click('#wxSeg button[data-t="4"]'); await settle(260);
  const wxMild = await heatGas();
  ok('colder week raises district heat demand', wxCold.heat > wxMild.heat * 1.3,
    `${wxMild.heat} → ${wxCold.heat} MW_th`);
  const hpCold = await page.evaluate(() => window.GS2.result.hours.reduce((a, h) => a + h.dem, 0));
  ok('…and heating electricity load with it', hpCold > 0);
  ok('…and the gas CHP follows the heat floor', wxCold.gasMin > wxMild.gasMin,
    `min ${wxMild.gasMin} → ${wxCold.gasMin} MW`);
  ok('…burning more gas', wxCold.gas > wxMild.gas, `${wxMild.gas} → ${wxCold.gas} MWh`);
  await page.click('#wxSeg button[data-t="0"]'); await settle(200);
  ok('reserve is reported as a share of hours', await page.evaluate(() =>
    /%/.test(document.getElementById('mReserve').textContent)));
  ok('peak deficit is tracked separately from total', await page.evaluate(() => {
    const k = window.GS2.k;
    return k.peakUn >= 0 && k.unMWh >= 0 && document.getElementById('mUnservedSub').textContent.includes('MWh'); }));
  ok('curtailment is reported in MWh', await page.evaluate(() =>
    document.getElementById('mCurt').textContent.includes('MWh')));
  ok('help modal documents S_base and its units', await page.evaluate(() => {
    const t = document.getElementById('helpModal').textContent;
    return t.includes('S') && t.includes('MW') && t.includes('per-unit'); }));
  ok('help modal separates fuel cost from the carbon price', await page.evaluate(() => {
    const t = document.getElementById('helpModal').textContent;
    return t.includes('55 \u20ac/MWh') && t.includes('35 \u20ac/MWh') && t.includes('80 \u20ac/t'); }));
  ok('RoCoF card shows S_base', /S \d+ MW/.test(await page.textContent('#mRocofSub')),
    await page.textContent('#mRocofSub'));
  ok('help modal explains the formulas', await page.evaluate(async () => {
    document.getElementById('helpBtn').click();
    const t = document.getElementById('helpModal').textContent;
    const okAll = t.includes('RoCoF') && t.includes('PM2.5') && t.includes('S');
    document.getElementById('helpClose').click();
    return okAll; }));

  /* ---------------- switch visuals (regression: model changed but UI did not) ---------------- */
  section('Switch visuals must follow the state');
  await openPage();
  for (const id of ['tDunkel', 'tV2g', 'tDr', 'tSyn']) {
    await page.evaluate(i => document.getElementById(i).closest('.systog').scrollIntoView({ block: 'center' }), id);
    await settle(120);
    const before = await switchState(id);
    await page.click('#' + id); await settle(220);
    const after = await switchState(id);
    ok(`${id}: switch turns visibly ON`, after.checked && after.on && after.bg !== before.bg && after.knob > before.knob,
      JSON.stringify({ on: after.on, bg: after.bg, knob: after.knob }));
    await page.click('#' + id); await settle(220);
    const back = await switchState(id);
    ok(`${id}: switch turns visibly OFF again`, !back.checked && !back.on && back.bg === before.bg && back.knob === before.knob,
      JSON.stringify({ on: back.on, bg: back.bg, knob: back.knob }));
  }
  const pvTile = await page.evaluate(() => {
    const t = [...document.querySelectorAll('#plantTogs .systog')][0];
    t.querySelector('input').click();
    const inp = t.querySelector('input');
    return { on: t.classList.contains('on'), checked: inp.checked }; });
  await settle(200);
  ok('plant tile shows its switch state', pvTile.on === pvTile.checked, JSON.stringify(pvTile));

  /* ---------------- visuals & layout ---------------- */
  section('Visuals & layout');
  ok('week chart renders stacked layers', await page.evaluate(() =>
    document.querySelectorAll('#weekChart path').length >= 9));
  ok('frequency chart renders a line', await page.evaluate(() =>
    document.querySelectorAll('#freqChart path').length >= 1));
  const sky = await page.evaluate(() => { window.GS2.setHour(3); const a = document.getElementById('skyTop').getAttribute('stop-color');
    window.GS2.setHour(13); const b = document.getElementById('skyTop').getAttribute('stop-color'); return a !== b; });
  ok('sky changes between night and midday', sky);
  ok('clock follows the scrubber', await page.evaluate(() => { window.GS2.setHour(30);
    return document.getElementById('nowHod').textContent === '06:00'; }),
    await page.textContent('#nowHod'));

  const layout = await page.evaluate(() => {
    const res = { overflow: [], trunc: [], noTip: [] };
    document.querySelectorAll('.cgroup').forEach(c => {
      const cr = c.getBoundingClientRect();
      c.querySelectorAll('.ctrl,.systog,.pbtn').forEach(e => {
        const r = e.getBoundingClientRect();
        if (r.right > cr.right + 1 || r.left < cr.left - 1) res.overflow.push(e.textContent.trim().slice(0, 18));
      });
      c.querySelectorAll('.systog span').forEach(s => {
        if (s.scrollWidth > s.clientWidth + 1) res.trunc.push(s.textContent.trim()); });
      c.querySelectorAll('label.ctrl,.systog').forEach(l => {
        if (!l.dataset.tip && !l.querySelector('.info')) res.noTip.push(l.textContent.trim().slice(0, 22)); });
    });
    return res;
  });
  ok('no control overflows its panel', layout.overflow.length === 0, layout.overflow.join(','));
  ok('no toggle label truncated', layout.trunc.length === 0, layout.trunc.join(','));
  ok('every control has a tooltip', layout.noTip.length === 0, layout.noTip.join(','));

  /* ---------------- teacher presets ---------------- */
  section('Teacher presets');
  await openPage();
  const presetBtn = i => `.presets .presetbtn:nth-of-type(${i})`;
  await page.evaluate(() => window.GS2.applyPreset(window.GS2.presets[0])); await settle(250);
  const pBase = await k();
  ok('baseline runs coal and is dirty', pBase.co2 > 400, base.co2.toFixed(0) + ' g/kWh');
  ok('…and the coal tile deliberately sits ON', await page.evaluate(() =>
    [...document.querySelectorAll('#plantTogs .systog')]
      .find(t => t.querySelector('input').dataset.key === 'coalOn')
      .classList.contains('on')));
  await page.evaluate(() => window.GS2.applyPreset(window.GS2.presets[1])); await settle(250);
  const exit = await k();
  ok('coal exit halves the carbon', exit.co2 < pBase.co2 * 0.6,
    `${pBase.co2.toFixed(0)} → ${exit.co2.toFixed(0)} g/kWh`);
  ok('…and the UI follows the preset (PV slider moved)', await page.textContent('#vPv') === '200',
    await page.textContent('#vPv'));
  await page.evaluate(() => window.GS2.applyPreset(window.GS2.presets[2])); await settle(250);
  const dunk = await k();
  ok('dunkelflaute preset collapses the renewable share', dunk.res < 20, dunk.res.toFixed(0) + '%');
  await page.evaluate(() => window.GS2.applyPreset(window.GS2.presets[3])); await settle(250);
  const full = await k();
  ok('100% RES attempt without imports shows blackouts', full.un > 10, full.un.toFixed(1) + '% unserved');
  ok('…with almost no carbon', full.co2 < 60, full.co2.toFixed(0) + ' g/kWh');

  /* ---------------- language & URL ---------------- */
  section('Language & shareable state');
  await page.click('#langBtn'); await settle(200);
  ok('EN switch translates the UI', (await page.textContent('.ctitle span')).includes('Plants'),
    await page.textContent('.ctitle span'));
  await page.click('#langBtn'); await settle(150);
  await setRange('sCoal', 40); await setToggle('tDunkel', true);
  const url = page.url();
  await openPage();
  await page.goto(url); await page.waitForFunction('window.GS2 && window.GS2.k', null, { timeout: 15000 });
  await settle(250);
  ok('shared URL restores the configuration',
    await page.evaluate(() => window.GS2.state.coalMW === 40 && window.GS2.state.dunkel === true),
    JSON.stringify(await page.evaluate(() => ({ coal: window.GS2.state.coalMW, dunkel: window.GS2.state.dunkel }))));

  ok('no JS errors during the whole run', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) {
  console.error('\nFATAL', e && e.message ? e.message : e);
  fails.push('FATAL ' + (e && e.message));
  process.exitCode = 2;
} finally {
  clearTimeout(WATCHDOG);
  try { await browser?.close(); } catch {}
  try { server.close(); } catch {}
  console.log(`\n${pass} passed, ${fails.length} failed`);
  if (fails.length) { console.log('FAILED:\n - ' + fails.join('\n - ')); process.exitCode = process.exitCode || 1; }
  else process.exitCode = 0;
}
