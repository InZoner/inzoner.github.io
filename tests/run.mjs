#!/usr/bin/env node
/**
 * GreenShift contract tests.
 * Drives the real page in Chromium (Playwright) and checks, for every control:
 *   1. the number it must change,
 *   2. the visual/animation state it must produce,
 * plus engine invariants (per-hour energy balance, ledger identity).
 *
 * Run: npm test          (HEADED=1 npm test to watch)
 */
import { chromium } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8781);
const SITE = process.env.SITE || '';   // e.g. SITE=https://inzoner.github.io/greenshift
const CHROME = process.env.CHROME ||
  `${process.env.HOME}/.cache/ms-playwright/chromium-1228/chrome-linux64/chrome`;

/* ---------------- static server ---------------- */
const MIME = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8', '.png':'image/png', '.svg':'image/svg+xml', '.json':'application/json' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
  let f = path.join(ROOT, decodeURIComponent(url.pathname));
  if (f.endsWith('/')) f = path.join(f, 'index.html');
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('nf'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(f).pipe(res);
});

/* ---------------- harness ---------------- */
let pass = 0; const fails = [];
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fails.push(`${name}${detail ? ' — ' + detail : ''}`); console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); }
};
const section = t => console.log(`\n▸ ${t}`);
const near = (a, b, tol) => Math.abs(a - b) <= tol;

let browser, page, errors = [];
const WATCHDOG = setTimeout(() => { console.error('\nWATCHDOG: run exceeded 240s — aborting'); process.exit(3); }, 240000);
WATCHDOG.unref?.();

let BASE = '';
async function openPage() {
  if (page) await page.context().close();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1300 } });
  page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  page.setDefaultNavigationTimeout(15000);
  page.on('pageerror', e => errors.push(String(e.message || e)));
  page.on('console', m => {
    const t = m.text();
    if (m.type() === 'error' && !/Failed to load resource/.test(t)) errors.push('console: ' + t);
  });
  page.on('response', r => {
    if (r.status() === 404 && !/favicon\.ico$/.test(r.url())) errors.push('404 ' + r.url());
  });
  await page.goto(`${BASE}/index.html?t=${Date.now()}`, { waitUntil: 'load' });
  await page.waitForFunction('window.__Y && window.GS', null, { timeout: 15000 });
  await page.bringToFront();
  await page.waitForTimeout(180);
}
const settle = (ms = 140) => page.waitForTimeout(ms);

const snap = () => page.evaluate(() => {
  const Y = window.__Y, g = id => document.getElementById(id).textContent;
  const sum = a => a.reduce((x, y) => x + y, 0);
  return {
    bill: Y.bill, co2: Y.co2, suf: Y.selfsuf, pvGen: Y.pvGen, windGen: Y.windGen,
    hpEl: sum(Y.hpEl), heat: sum(Y.heatTh), loadTot: Y.loadTot, imp: Y.imp, exp: Y.exp,
    v2h: Y.evDis, v2g: Y.v2gEnergy, wear: Y.wearCost, battFlow: sum(Y.battFlow.map(Math.abs)),
    peakImp: Y.peakImp, winterImp: Y.winterImp,
    txt: { bill: g('mBill'), suf: g('mSelfsuf'), co2: g('mCo2'), ev: g('evTxt'), wind: g('windTxt') },
    sys: JSON.parse(JSON.stringify(window.GS.state.sys)),
    app: JSON.parse(JSON.stringify(window.GS.state.app))
  };
});

async function clickToggle(id) {
  const before = await page.isChecked('#' + id);
  await page.click('#' + id);
  await settle();
  return { before, after: await page.isChecked('#' + id) };
}
async function setToggle(id, want) {
  const cur = await page.isChecked('#' + id);
  if (cur !== want) { await page.click('#' + id); await settle(); }
}
async function setRange(id, val) {
  await page.evaluate(([i, v]) => { const e = document.getElementById(i); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); }, [id, val]);
  await settle();
}
async function setSelect(id, val) {
  await page.evaluate(([i, v]) => { const e = document.getElementById(i); e.value = v; e.dispatchEvent(new Event('change', { bubbles: true })); }, [id, val]);
  await settle();
}
async function setNum(id, val) {
  await page.evaluate(([i, v]) => { const e = document.getElementById(i); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); }, [id, val]);
  await settle();
}
async function goHour(day, hour) {   // day = 0-based day of the baked year, hour = local clock
  // day = 0-based day index in the baked (non-leap) year, local clock hour
  await page.evaluate(([d, h]) => {
    const s = document.getElementById('scrub');
    let idx = d * 24;
    for (let k = d * 24; k < d * 24 + 24; k++) if (window.GS.localHour(k) === h) { idx = k; break; }
    s.value = idx; s.dispatchEvent(new Event('input', { bubbles: true }));
  }, [day, hour]);
  await settle(60);
  await tickFrames(5);
}
const opacity = sel => page.evaluate(s => getComputedStyle(document.querySelector(s)).opacity, sel);
const tickFrames = (n = 5) => page.evaluate(n => window.GS.tick(n, 0.25), n);
const framesSeen = () => page.evaluate(() => window.__frames);
const particles = () => page.evaluate(() => {
  const o = {};
  for (const c of document.querySelectorAll('#flows circle')) {
    if (parseFloat(c.style.opacity || 0) > 0.3) { const k = c.getAttribute('fill'); o[k] = (o[k] || 0) + 1; }
  }
  return o;
});

/* ---------------- suite ---------------- */
(async () => {
  if (!SITE) await new Promise((res, rej) => { server.once('error', rej); server.listen(PORT, res); });
  BASE = SITE || `http://127.0.0.1:${PORT}/greenshift`;
  browser = await chromium.launch({
    executablePath: CHROME, headless: !process.env.HEADED, timeout: 20000,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--force-color-profile=srgb']
  });

  /* ---- boot ---- */
  console.log('launching browser…');
  section('Boot & integrity');
  await openPage();
  let s0 = await snap();
  ok('page boots without JS errors', errors.length === 0, errors.join(' | '));
  ok('6 city datasets loaded', (await page.evaluate(() => window.GS.cities.length)) === 6);
  ok('4 missions rendered', (await page.locator('.mcard').count()) === 4);
  ok('baseline bill is a finite number', Number.isFinite(s0.bill), String(s0.bill));

  section('Physics invariants (all 8 760 hours)');
  const inv = await page.evaluate(() => {
    const Y = window.__Y; let bad = 0, worst = 0;
    for (let i = 0; i < Y.pv.length; i++) {
      // EV grid-charging is part of `load`, so the EV only ever *adds* to supply here.
      const inflow = Y.pv[i] + Y.wind[i] + Y.impArr[i] + Math.max(Y.battFlow[i], 0) + Math.max(Y.evFlow[i], 0);
      const out = Y.load[i] + Y.expArr[i] + Y.v2gArr[i] + Math.max(-Y.battFlow[i], 0);
      const loss = inflow - out;
      if (loss < -1e-6) bad++;
      if (loss < worst) worst = loss;
    }
    return { bad, worst };
  });
  ok('energy balance holds every hour (supply ≥ demand)', inv.bad === 0, `${inv.bad} violating hours, worst ${inv.worst.toFixed(6)}`);

  const ledger = await page.evaluate(() => {
    const Y = window.__Y, S = window.GS.state;
    const price = h => S.tou ? (window.GS.inPeak(S, h) ? S.peak : S.off) : S.flat;
    let sum = 0;
    for (let i = 0; i < Y.impArr.length; i++) {
      const h = window.GS.localHour(i);
      const credit = S.netMeter ? price(h) : S.exp;
      sum += Y.impArr[i] * price(h) - Y.expArr[i] * credit - Y.v2gArr[i] * price(h);
    }
    sum += Y.wearCost;
    return { sum, bill: Y.bill, diff: Math.abs(sum - Y.bill) };
  });
  ok('ledger identity: recomputed cost = reported bill', ledger.diff < 1.0, `diff ${ledger.diff.toFixed(3)} €`);
  ok('self-sufficiency within 0–100 %', s0.suf >= 0 && s0.suf <= 100);
  ok('wear cost is non-negative', s0.wear >= 0);

  /* ---- system toggles ---- */
  section('System toggles → numbers + visuals');
  const billOn = s0.bill;
  let t = await clickToggle('sysPv');
  let s = await snap();
  ok('PV tile flips off', t.before === true && t.after === false);
  ok('PV off → pvGen = 0', s.pvGen === 0, String(s.pvGen));
  ok('PV off → bill rises', s.bill > billOn + 50, `${billOn.toFixed(0)} → ${s.bill.toFixed(0)}`);
  ok('PV off → panels dimmed', near(+await opacity('#pvPanels'), 0.18, 0.02), await opacity('#pvPanels'));
  await setToggle('sysPv', true);

  t = await clickToggle('sysHp');
  s = await snap();
  ok('heat-pump tile flips off', t.after === false);
  ok('HP off → resistive 1:1 (hpEl ≈ heat)', near(s.hpEl, s.heat, s.heat * 0.02), `${s.hpEl.toFixed(0)} vs ${s.heat.toFixed(0)}`);
  ok('HP off → bill rises', s.bill > billOn + 200);
  ok('HP off → unit hidden, boiler icon shown', (+await opacity('#hpUnit')) === 0 && (+await opacity('#hpOffIcon')) === 1);
  await setToggle('sysHp', true);

  t = await clickToggle('sysBatt');
  s = await snap();
  ok('battery tile flips off', t.after === false);
  ok('battery off → no charge/discharge flow', s.battFlow === 0, String(s.battFlow));
  ok('battery off → dimmed', near(+await opacity('#battUnit'), 0.22, 0.03));
  await setToggle('sysBatt', true);

  t = await clickToggle('sysEv');
  s = await snap();
  ok('car tile flips off', t.after === false);
  ok('car off → no V2H and no V2G', s.v2h === 0 && s.v2g === 0);
  ok('car off → dimmed', near(+await opacity('#evGroup'), 0.15, 0.03));
  await setToggle('sysEv', true);

  t = await clickToggle('sysWind');
  s = await snap();
  ok('wind tile flips off', t.after === false);
  ok('wind off → windGen = 0', s.windGen === 0);

  /* ---- appliances ---- */
  section('Appliance toggles → load');
  const load0 = (await page.evaluate(() => window.__Y.loadFixed));
  await setToggle('appBoiler', true); let lb = await page.evaluate(() => window.__Y.loadFixed);
  ok('boiler adds ~1500 kWh/yr', near(lb - load0, 1500, 120), `+${(lb - load0).toFixed(0)}`);
  await setToggle('appBoiler', false);
  await setToggle('appAc', true); let la = await page.evaluate(() => window.__Y.loadFixed);
  ok('AC adds ~900 kWh/yr', near(la - load0, 900, 120), `+${(la - load0).toFixed(0)}`);
  await setToggle('appAc', false);
  await setToggle('appCook', true); let lc = await page.evaluate(() => window.__Y.loadFixed);
  ok('cooking adds ~700 kWh/yr', near(lc - load0, 700, 120), `+${(lc - load0).toFixed(0)}`);
  await setToggle('appCook', false);

  /* ---- ranges ---- */
  section('Sliders → numbers');
  await setRange('sPv', 0); let z = await snap();
  ok('PV slider 0 → pvGen 0', z.pvGen === 0);
  await setRange('sPv', 12); let big = await snap();
  ok('PV 12 kWp produces more than 6', big.pvGen > (await (async () => { await setRange('sPv', 6); return (await snap()).pvGen; })()));
  await setRange('sBatt', 0); let b0 = await snap();
  await setRange('sBatt', 20); let b20 = await snap();
  ok('bigger battery → higher autonomy', b20.suf > b0.suf, `${b0.suf.toFixed(0)}% → ${b20.suf.toFixed(0)}%`);
  await setRange('sWind', 0); ok('wind slider 0 → windGen 0', (await snap()).windGen === 0);
  await setRange('sWind', 1);

  /* ---- selects ---- */
  section('Location / orientation / emitter / source');
  await setSelect('selCity', 'lovech'); const lovech = (await snap()).pvGen;
  await setSelect('selCity', 'plovdiv'); const plovdiv = (await snap()).pvGen;
  ok('city change alters PV yield', plovdiv !== lovech, `${Math.round(lovech)} vs ${Math.round(plovdiv)} kWh`);
  await setSelect('selCity', 'lovech');
  await setSelect('selTilt', 'south'); const southPv = (await snap()).pvGen;
  await setSelect('selTilt', 'ew'); const ewPv = (await snap()).pvGen;
  ok('east-west roof yields less than south', ewPv < southPv, `${Math.round(ewPv)} < ${Math.round(southPv)}`);
  await setSelect('selTilt', 'south');
  await setSelect('selTerrain', 'open'); const openW = (await snap()).windGen;
  await setSelect('selTerrain', 'urban'); const urbanW = (await snap()).windGen;
  ok('urban terrain ≤ open field wind', urbanW <= openW, `${Math.round(urbanW)} ≤ ${Math.round(openW)}`);
  await setSelect('selTerrain', 'open');
  await setSelect('selEmitter', 'floor'); const eFloor = (await snap()).hpEl;
  await setSelect('selEmitter', 'radiator'); const eRad = (await snap()).hpEl;
  ok('radiators need more electricity than floor heating', eRad > eFloor * 1.2, `${eFloor.toFixed(0)} → ${eRad.toFixed(0)} kWh`);
  await setSelect('selEmitter', 'floor');

  /* ---- toggles: tariff, capex, stress ---- */
  section('Tariff / CAPEX / stress');
  const baseBill = (await snap()).bill;
  await setToggle('tNet', true); const nm = (await snap()).bill;
  ok('net metering lowers the bill', nm < baseBill, `${baseBill.toFixed(0)} → ${nm.toFixed(0)} €`);
  await setToggle('tNet', false);
  await setToggle('tCapex', true);
  const capex = await page.evaluate(() => ({
    hidden: document.getElementById('capexRow').hidden,
    inv: document.getElementById('mCapex').textContent,
    pay: document.getElementById('mPayback').textContent
  }));
  ok('CAPEX row visible with a payback figure', !capex.hidden && /\d/.test(capex.pay), JSON.stringify(capex));
  await setToggle('tCapex', false);
  const peakBill = (await snap()).bill;
  await setNum('nPeak', 0.30); const peakHigh = (await snap()).bill;
  ok('peak price input changes the result', peakHigh !== peakBill, `${peakBill.toFixed(0)} → ${peakHigh.toFixed(0)} €`);
  await setNum('nPeak', 0.15);
  const b2 = (await snap()).bill;
  await setToggle('tStress', true); const bs = (await snap()).bill;
  ok('cold-winter stress raises the bill', bs > b2 + 20, `${b2.toFixed(0)} → ${bs.toFixed(0)} €`);
  await setToggle('tStress', false);
  await setToggle('tV2g', false); ok('V2G toggle off → no V2G energy', (await snap()).v2g === 0);
  await setToggle('tV2g', true);

  /* ---- animation ---- */
  section('Animation & flow direction');
  await goHour(14, 19);           // winter, 19:00 local (peak, car home)
  let p1 = await particles();
  let ev1 = (await snap()).txt.ev;
  ok('19:00 → car sells to grid (label)', /мрежа/.test(ev1), ev1);
  ok('19:00 → gold car→house particles', (p1['#ffd166'] || 0) > 0, JSON.stringify(p1));
  ok('19:00 → green export particles', (p1['#3ddc84'] || 0) > 0, JSON.stringify(p1));

  await goHour(14, 1);            // winter, 01:00 local (charging)
  let p2 = await particles();
  let ev2 = (await snap()).txt.ev;
  ok('01:00 → car charging (label)', /заряд/.test(ev2), ev2);
  ok('01:00 → red import particles', (p2['#e5484d'] || 0) > 0, JSON.stringify(p2));

  await goHour(172, 13);          // summer midday
  let p3 = await particles();
  ok('summer noon → yellow PV particles', (p3['#ffd93d'] || 0) > 0, JSON.stringify(p3));
  await setToggle('sysWind', false);
  let p4 = await particles();
  ok('wind off → no teal wind particles', (p4['#8ffaea'] || 0) === 0, JSON.stringify(p4));
  await setToggle('sysWind', true);

  /* ---- layout integrity (guards the 'tiles overlap' + 'broken markup' bugs) ---- */
  section('Layout integrity & discoverability');
  const layout = await page.evaluate(() => {
    const res = { overflow: [], truncated: [], missingTip: [], badInputs: [] };
    document.querySelectorAll('.cgroup').forEach(c => {
      const cr = c.getBoundingClientRect();
      c.querySelectorAll('.systog,.ctrl,.numrow,.tog,.pbtn,.seg').forEach(e => {
        const r = e.getBoundingClientRect();
        if (r.right > cr.right + 1 || r.left < cr.left - 1) res.overflow.push(e.textContent.trim().slice(0, 18));
      });
      c.querySelectorAll('.systog span').forEach(sp => {
        if (sp.scrollWidth > sp.clientWidth + 1) res.truncated.push(sp.textContent.trim());
      });
      c.querySelectorAll('label.ctrl, label.tog, div.tog, .numrow label').forEach(l => {
        if (!l.querySelector('.info') && !l.dataset.tip) res.missingTip.push((l.textContent || '').trim().slice(0, 22));
      });
      c.querySelectorAll('input[type=number]').forEach(i => { if (!i.id) res.badInputs.push(i.outerHTML.slice(0, 30)); });
    });
    // every declared number input must still be a well-formed input element
    ['nPeak','nOff','nFlat','nExport','nPvCost','nBattCost','nHpCost','nV2gCost','nWindCost','nWear']
      .forEach(id => { const e = document.getElementById(id);
        if (!e || e.tagName !== 'INPUT' || e.type !== 'number') res.badInputs.push(id); });
    return res;
  });
  ok('no control overflows its panel', layout.overflow.length === 0, layout.overflow.join(','));
  ok('no toggle label is truncated', layout.truncated.length === 0, layout.truncated.join(','));
  ok('every control has a tooltip', layout.missingTip.length === 0, layout.missingTip.join(','));
  ok('number inputs are intact (no broken markup)', layout.badInputs.length === 0, layout.badInputs.join(','));

  const tips = await page.evaluate(() => document.querySelectorAll('.info,[data-tip]').length);
  ok('tooltips are present across the UI (≥40)', tips >= 40, String(tips));

  /* ---- UX: missions, pin, share, projector, lang ---- */
  section('Missions / compare / share / projector / language');
  ok('missions show a pass/fail state', (await page.locator('.mcard.ok, .mcard.bad').count()) === 4);
  await page.click('#btnPin'); await settle();
  const pinTxt = await page.textContent('#cmpBody');
  ok('pin captures a snapshot', /📌/.test(pinTxt), pinTxt.slice(0, 40));
  await setRange('sBatt', 18);
  ok('deltas appear after changing something', /сметка/.test(await page.textContent('#cmpBody')));

  const url = page.url();
  const billBefore = (await snap()).bill;
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction('window.__Y && window.GS');
  await settle();
  const billAfter = (await snap()).bill;
  ok('shared URL restores identical result', near(billBefore, billAfter, 0.5), `${billBefore.toFixed(1)} vs ${billAfter.toFixed(1)}`);

  await page.click('#fullBtn'); await settle();
  ok('projector mode hides controls', (await page.evaluate(() => getComputedStyle(document.querySelector('.controlsbar')).display)) === 'none');
  await page.click('#exitPresent'); await settle();
  await page.click('#langBtn'); await settle();
  ok('language switch translates labels', /Self-sufficiency/.test(await page.textContent('[data-k=selfsuf]')));
  await page.click('#langBtn'); await settle();
  await page.click('.info[data-tip=bill]'); await settle();
  ok('tooltip opens on the ⓘ button', (await page.evaluate(() => document.getElementById('tip').style.display)) === 'block');

  const f0 = await framesSeen(); await page.waitForTimeout(1600); const f1 = await framesSeen();
  ok('animation loop is running (frames advance)', f1 > f0, `${f0} → ${f1}`);
  ok('no JS errors during the whole run', errors.length === 0, errors.slice(0, 3).join(' | '));

  /* ---- summary ---- */
  clearTimeout(WATCHDOG);
  await browser.close(); if (!SITE) server.close();
  console.log(`\n${pass} passed, ${fails.length} failed`);
  if (fails.length) { console.log('\nFailures:'); fails.forEach(f => console.log(' - ' + f)); process.exitCode = 1; }
})().catch(async e => {
  console.error('FATAL', e && e.message || e);
  if (errors.length) console.error('page errors:', errors.slice(0, 5));
  try { if (browser) await browser.close(); } catch {}
  try { server.close(); } catch {}
  process.exit(2);
});
