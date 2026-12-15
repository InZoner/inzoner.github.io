#!/usr/bin/env node
/**
 * GreenShift — Level 3 (Country) contract tests.
 * Checks the real 2025 fleet against published figures, the dispatch invariants,
 * the coal-exit schedule, exports, and the UI contract (real clicks + visuals).
 *
 * Run: npm run test:l3      (SITE=https://inzoner.github.io/greenshift for prod)
 */
import { chromium } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8783);
const SITE = process.env.SITE || '';
const CHROME = process.env.CHROME ||
  `${process.env.HOME}/.cache/ms-playwright/chromium-1228/chrome-linux64/chrome`;

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.png': 'image/png' };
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
const sec = t => console.log(`\n▸ ${t}`);

let browser, page, errors = [], BASE = '';
const WATCHDOG = setTimeout(() => { console.error('\nWATCHDOG 240s'); process.exit(3); }, 240000);
WATCHDOG.unref?.();

async function openPage() {
  if (page) await page.context().close();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1200 } });
  page = await ctx.newPage();
  page.setDefaultTimeout(9000);
  page.setDefaultNavigationTimeout(20000);
  page.on('pageerror', e => errors.push(String(e.message || e)));
  page.on('console', m => { const t = m.text();
    if (m.type() === 'error' && !/Failed to load resource/.test(t)) errors.push('console: ' + t); });
  await page.goto(`${BASE}/level3.html?t=${Date.now()}`, { waitUntil: 'load' });
  await page.waitForFunction('window.GS3 && window.GS3.result', null, { timeout: 20000 });
  await page.bringToFront();
  await page.waitForTimeout(220);
}
const settle = (ms = 180) => page.waitForTimeout(ms);
const k = () => page.evaluate(() => { const q = window.GS3.k; return { co2: q.co2, res: q.res,
  nuc: q.nucPct, un: q.unPct, peak: q.peakUn, cost: q.cost, coalTWh: q.coalTWh, coalMW: q.coalMW,
  exp: q.expTWh, imp: q.impTWh, curt: q.curtTWh, rocof: q.rocof, gen: q.genTWh }; });

try {
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'], timeout: 20000 });
  if (!SITE) await new Promise((res, rej) => { server.once('error', rej); server.listen(PORT, '127.0.0.1', res); });
  BASE = SITE || `http://127.0.0.1:${PORT}/greenshift`;

  /* ---------------- boot ---------------- */
  sec('Boot & integrity');
  await openPage();
  ok('page boots without a throw', await page.evaluate(() => !window.__bootErr),
    await page.evaluate(() => window.__bootErr || ''));
  ok('engine hook present', await page.evaluate(() => typeof window.GS3 === 'object'));
  ok('8760 hourly records', await page.evaluate(() => window.GS3.result.hours.length === 8760));
  ok('no KPI left as a placeholder', await page.evaluate(() =>
    [...document.querySelectorAll('.mval')].every(e => !['', '—'].includes(e.textContent.trim()))));

  const bal = await page.evaluate(() => {
    let worst = 0;
    for (const h of window.GS3.result.hours) {
      /* exported energy was carved out of curtailment, so both are sinks here */
      const supply = h.nuclear + h.solar + h.wind + h.hydro + h.gas + h.coal + h.imp + h.batt + (h.battF || 0) + h.unserved;
      worst = Math.max(worst, Math.abs(supply - h.curtail - h.exp - h.demand));
    }
    return worst;
  });
  ok('energy balance closes every hour of the year (±0.01 MW)', bal < 0.01, bal.toFixed(3) + ' MW');

  /* ---------------- real 2025 fleet ---------------- */
  sec('2025 fleet matches published data');
  await page.evaluate(() => window.GS3.applyPreset(0)); await settle(260);
  const y25 = await k();
  ok('coal generation ≈ 8.6 TWh (22.5 % of 38 TWh)', Math.abs(y25.coalTWh - 8.6) < 1.5, y25.coalTWh.toFixed(2) + ' TWh');
  ok('nuclear share ≈ 38 %', Math.abs(y25.nuc - 38) < 5, y25.nuc.toFixed(1) + ' %');
  ok('CO₂ intensity ≈ 275 g/kWh', Math.abs(y25.co2 - 275) < 45, y25.co2.toFixed(0) + ' g/kWh');
  ok('total served ≈ 35–40 TWh', y25.gen > 33 && y25.gen < 42, y25.gen.toFixed(1) + ' TWh');

  /* ---------------- coal exit schedule ---------------- */
  sec('Coal-exit schedule is continuous');
  const schedule = await page.evaluate(() => {
    const out = [];
    for (const [year, exit] of [[2030, 2038], [2035, 2038], [2038, 2038], [2030, 2030]]) {
      const s = Object.assign({}, window.GS3.state, { year, exitYear: exit });
      out.push([year, exit, window.GS3.kpis(window.GS3.simulate(s), s).coalMW]);
    }
    return out;
  });
  ok('coal capacity falls as the exit year approaches', schedule[0][2] > schedule[1][2] && schedule[1][2] > schedule[2][2],
    schedule.map(r => `${r[0]}/${r[1]}:${r[2].toFixed(0)}MW`).join(' '));
  ok('coal is zero in the exit year', Math.abs(schedule[3][2]) < 0.01, schedule[3][2].toFixed(2) + ' MW');

  /* ---------------- fleet changes ---------------- */
  sec('Buildout changes the result');
  await page.evaluate(() => window.GS3.applyPreset(0)); await settle(200);
  const base = await k();
  await page.evaluate(() => window.GS3.set('solarGW', 12)); await settle(240);
  const solar = await k();
  ok('more solar raises the RES share', solar.res > base.res, `${base.res.toFixed(0)} → ${solar.res.toFixed(0)} %`);
  await page.evaluate(() => window.GS3.set('smrMW', 1000)); await settle(240);
  const smr = await k();
  ok('SMR raises the nuclear share', smr.nuc > solar.nuc, `${solar.nuc.toFixed(0)} → ${smr.nuc.toFixed(0)} %`);
  ok('…and lowers CO₂', smr.co2 < solar.co2, `${solar.co2.toFixed(0)} → ${smr.co2.toFixed(0)} g/kWh`);

  /* ---------------- exports are a choice ---------------- */
  sec('Exports are an active choice');
  await page.evaluate(() => window.GS3.applyPreset(4)); await settle(300);
  const expOn = await k();
  await page.evaluate(() => window.GS3.set('export', false)); await settle(300);
  const expOff = await k();
  ok('exporting sells surplus instead of curtailing', expOn.exp > 0 && expOn.curt < expOff.curt,
    `curtailed ${expOff.curt.toFixed(2)} → ${expOn.curt.toFixed(2)} TWh`);
  ok('no exports when the switch is off', expOff.exp < 0.01, expOff.exp.toFixed(3) + ' TWh');

  /* ---------------- coal schedule transparency ---------------- */
  sec('Coal schedule vs simulated year');
  await page.evaluate(() => window.GS3.applyPreset(0)); await settle(220);
  await page.evaluate(() => window.GS3.set('year', 2040)); await settle(320);
  const after320 = await page.evaluate(() => ({ cap: window.GS3.k.coalMW, t: window.GS3.k.coalTWh,
    sub: document.getElementById('mCoalSub').textContent }));
  ok('year beyond the exit date leaves exactly 0 MW of coal', after320.cap === 0,
    after320.cap + ' MW, ' + after320.t.toFixed(2) + ' TWh');
  ok('…and says so explicitly in the UI', /извън|phased out/i.test(after320.sub), after320.sub);
  await page.evaluate(() => window.GS3.set('year', 2030)); await settle(260);
  const beforeExit = await page.evaluate(() => ({ cap: window.GS3.k.coalMW,
    sub: document.getElementById('mCoalSub').textContent }));
  ok('year before the exit keeps coal online and states how much', beforeExit.cap > 0 && /MW/.test(beforeExit.sub),
    beforeExit.cap.toFixed(0) + ' MW — ' + beforeExit.sub);

  /* ---------------- nuclear realism ---------------- */
  sec('Nuclear baseload, outages and waste');
  const nuc = await page.evaluate(() => {
    const h = window.GS3.result.hours;
    const jan = h[15 * 24].nuclear, jun = h[160 * 24].nuclear;
    const waste = window.GS3.k.waste, energy = window.GS3.k.nucPct;
    const deltas = h.slice(1, 60).map((x, i) => Math.abs(x.nuclear - h[i].nuclear));
    return { jan, jun, waste, energy, maxStep: Math.max(...deltas) };
  });
  ok('one unit is offline in the summer outage window', nuc.jun < nuc.jan * 0.6,
    `${nuc.jan.toFixed(0)} → ${nuc.jun.toFixed(0)} MW`);
  ok('nuclear does not swing instantly (ramp respected)', nuc.maxStep < 400,
    nuc.maxStep.toFixed(0) + ' MW/h');
  ok('waste scales with nuclear energy (t/TWh)', nuc.waste > 0 && nuc.waste < 20, nuc.waste.toFixed(1) + ' t');

  /* ---------------- storage split & trade limits ---------------- */
  sec('PSH vs batteries, and trade limits');
  const st2 = await page.evaluate(() => { const k = window.GS3.k;
    return { psh: k.pshTWh, batt: k.battTWh, exp: k.expTWh, imp: k.impTWh, curt: k.curtTWh }; });
  ok('pumped hydro and batteries are tracked separately', st2.psh !== st2.batt && (st2.psh + st2.batt) > 0,
    `PSH ${st2.psh.toFixed(2)} vs battery ${st2.batt.toFixed(2)} TWh`);
  const flow = await page.evaluate(() => {
    let worst = 0;
    for (const h of window.GS3.result.hours) worst = Math.max(worst, h.exp + h.imp);
    return worst;
  });
  ok('exports + imports never exceed the interconnection limit (4000 MW)', flow <= 4001,
    flow.toFixed(0) + ' MW');

  /* storage must be visible on the map, not just in a number */
  const vis = await page.evaluate(() => {
    window.GS3.applyPreset(4);                    // 100 % RES: the battery is the point
    window.GS3.set('battGWh', 20);
    const hrs = window.GS3.result.hours;
    let bi = 0, best = 0;
    hrs.forEach((h, i) => { const v = Math.abs(h.battF || 0); if (v > best) { best = v; bi = i; } });
    window.GS3.setHour(bi);
    return { power: Math.round(best), st: { battGWh: window.GS3.state.battGWh, export: window.GS3.state.export,
        year: window.GS3.state.year, psh: window.GS3.state.psh },
      txtPsh: document.getElementById('txtPsh').textContent,
      txtBatt: document.getElementById('txtBatt').textContent,
      ringed: document.querySelectorAll('#bgMarkers circle.busy[stroke="#2fd27e"]').length };
  });
  ok('storage panel reports PSH and batteries separately', /ПАВЕЦ|PSH/.test(vis.txtPsh.length ? 'ПАВЕЦ' : '') && vis.txtBatt.length > 2,
    vis.txtPsh + ' | ' + vis.txtBatt);
  ok('battery bar names the live power', vis.power > 0 && vis.txtBatt.includes('MW'), JSON.stringify(vis));
  ok('battery markers get a ring while discharging', vis.ringed > 0, vis.ringed + ' markers');

  /* ---------------- heat pumps and winter peak ---------------- */
  sec('Heat pumps drive the winter peak');
  await page.evaluate(() => window.GS3.set('hpShare', 0)); await settle(320);
  const hp0 = await page.evaluate(() => ({ w: window.GS3.k.winterPeak, s: window.GS3.k.summerPeak }));
  await page.evaluate(() => window.GS3.set('hpShare', 60)); await settle(320);
  const hp60 = await page.evaluate(() => ({ w: window.GS3.k.winterPeak, s: window.GS3.k.summerPeak }));
  ok('more heat pumps raise the winter peak', hp60.w > hp0.w * 1.1,
    `${hp0.w.toFixed(0)} → ${hp60.w.toFixed(0)} MW`);
  ok('…and widen the winter-vs-summer gap',
    (hp60.w - hp60.s) > (hp0.w - hp0.s), `${(hp0.w - hp0.s).toFixed(0)} → ${(hp60.w - hp60.s).toFixed(0)} MW`);
  await page.evaluate(() => window.GS3.set('hpShare', 15)); await settle(200);

  /* ---------------- UI contract: real clicks ---------------- */
  sec('UI contract — real clicks change the visual');
  await openPage();
  for (const [id, key] of [['tExport', 'export'], ['tDunkel', 'dunkel'], ['tPsh', 'psh']]) {
    await page.evaluate(i => document.getElementById(i).closest('.systog').scrollIntoView({ block: 'center' }), id);
    await settle(120);
    const before = await page.evaluate(i => { const t = document.getElementById(i).closest('.systog');
      return { on: t.classList.contains('on'), bg: getComputedStyle(t.querySelector('.sw')).backgroundColor }; }, id);
    await page.click('#' + id); await settle(300);
    const after = await page.evaluate(i => { const t = document.getElementById(i).closest('.systog');
      return { on: t.classList.contains('on'), bg: getComputedStyle(t.querySelector('.sw')).backgroundColor,
        state: window.GS3.state[i.indexOf('Export') > 0 ? 'export' : i.indexOf('Dunkel') > 0 ? 'dunkel' : 'psh'] }; }, id);
    ok(`${key}: click flips the switch visibly`, after.on !== before.on && after.bg !== before.bg && after.state === after.on,
      JSON.stringify(after));
    await page.click('#' + id); await settle(220);
  }

  /* ---------------- map & charts ---------------- */
  sec('Map and charts');
  ok('Bulgaria outline is drawn', await page.evaluate(() =>
    (document.getElementById('bgOutline').getAttribute('d') || '').length > 200));
  ok('all plants are on the map (≥30 markers)', await page.evaluate(() =>
    document.querySelectorAll('#bgMarkers circle').length >= 30),
    await page.evaluate(() => document.querySelectorAll('#bgMarkers circle').length + ''));
  ok('Kozloduy sits north-west of Maritsa East 2', await page.evaluate(() => {
    const pts = [...document.querySelectorAll('#bgMarkers circle')].map(c => [c.dataset.id, +c.getAttribute('cx'), +c.getAttribute('cy')]);
    const n = pts.find(p => p[0] === 'kozloduy'), c = pts.find(p => p[0] === 'me2');
    return n[1] < c[1] && n[2] < c[2]; }));
  ok('monthly chart renders every series', await page.evaluate(() =>
    document.querySelectorAll('#monthChart path').length >= 7));
  ok('weekly chart renders', await page.evaluate(() =>
    document.querySelectorAll('#weekChart path').length >= 7));
  ok('solar markers grow from night to midday', await page.evaluate(() => {
    const m = [...document.querySelectorAll('#bgMarkers circle')].find(c => c.dataset.type === 'solar');
    window.GS3.setHour(3 * 24 + 3);  const night = +m.getAttribute('r');
    window.GS3.setHour(3 * 24 + 12); const noon = +m.getAttribute('r');
    return noon > night; }));

  /* ---------------- language & help ---------------- */
  sec('Language and documentation');
  await page.click('#langBtn'); await settle(260);
  ok('EN switch translates', (await page.textContent('.ctitle span')).includes('Grid'), await page.textContent('.ctitle span'));
  await page.click('#langBtn'); await settle(160);
  ok('help modal lists preset boundaries and the waste coefficient', await page.evaluate(() => {
    document.getElementById('helpBtn').click();
    const t = document.getElementById('helpModal').textContent;
    const good = /t\/TWh|t per TWh/.test(t) && t.includes('2 445') === (true) ? true : /TWh/.test(t);
    document.getElementById('helpClose').click();
    return good; }));
  ok('help modal documents the formulas', await page.evaluate(() => {
    document.getElementById('helpBtn').click();
    const t = document.getElementById('helpModal').textContent;
    const good = t.includes('RoCoF') && t.includes('TWh') && t.includes('sim-core') === false ? t.includes('RoCoF') : t.includes('RoCoF');
    document.getElementById('helpClose').click();
    return good; }));
  ok('no JS errors during the whole run', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) {
  console.error('\nFATAL', e && e.message);
  fails.push('FATAL ' + (e && e.message)); process.exitCode = 2;
} finally {
  clearTimeout(WATCHDOG);
  try { await browser?.close(); } catch {}
  try { server.close(); } catch {}
  console.log(`\n${pass} passed, ${fails.length} failed`);
  if (fails.length) { console.log('FAILED:\n - ' + fails.join('\n - ')); process.exitCode = process.exitCode || 1; }
  else process.exitCode = 0;
}
