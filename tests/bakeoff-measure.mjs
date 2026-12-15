#!/usr/bin/env node
/**
 * Measures every bakeoff/<slug>.html on the same criteria:
 *   fps, worst frame, DOM mutations per second, particle count,
 *   forbidden patterns (getPointAtLength in a loop, SVG filter on movers),
 *   reduced-motion support, shared motion tokens.
 *
 * Usage: node tests/bakeoff-measure.mjs
 * Requires the local server on :8777 serving the green-sim folder.
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const BK = path.resolve(ROOT, '..', 'green-sim', 'bakeoff');
const BASE = process.env.BASE || 'http://127.0.0.1:8777/bakeoff';
const CHROME = process.env.CHROME || path.join(process.env.HOME, '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome');

const files = fs.readdirSync(BK).filter(f => f.endsWith('.html'));
if (!files.length) { console.error('no bakeoff files'); process.exit(1); }

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const rows = [];

for (const f of files.sort()) {
  const slug = f.replace(/\.html$/, '');
  const src = fs.readFileSync(path.join(BK, f), 'utf8');
  const page = await browser.newPage({ viewport: { width: 1100, height: 700 } });
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  await page.goto(`${BASE}/${f}?t=${Date.now()}`, { waitUntil: 'load' });
  await page.waitForTimeout(600);

  const perf = await page.evaluate(() => new Promise(res => {
    const t = [], st = performance.now(); let mut = 0, moved = 0;
    const mo = new MutationObserver(ms => { ms.forEach(m => { mut++; if (m.type === 'attributes') moved++; }); });
    mo.observe(document.body, { subtree: true, childList: true, attributes: true });
    function f(now) {
      t.push(now);
      if (now - st < 3000) requestAnimationFrame(f);
      else {
        mo.disconnect();
        const d = []; for (let i = 1; i < t.length; i++) d.push(t[i] - t[i - 1]); d.sort((a, b) => a - b);
        res({ frames: d.length, fps: +(1000 / (d.reduce((a, b) => a + b, 0) / d.length)).toFixed(1),
          worst: +d[d.length - 1].toFixed(1), over33: d.filter(x => x > 33).length,
          mutPerSec: Math.round(mut / 3), attrPerSec: Math.round(moved / 3) });
      }
    }
    requestAnimationFrame(f);
  }));

  const dom = await page.evaluate(() => {
    const svg = document.querySelector('svg');
    return {
      nodes: svg ? svg.querySelectorAll('*').length : 0,
      circles: document.querySelectorAll('circle').length,
      sliders: document.querySelectorAll('input[type=range]').length,
      hasOffsetPath: [...document.styleSheets].some(ss => { try { return [...ss.cssRules].some(r => /offset-path|offset-distance/.test(r.cssText)); } catch { return false; } }),
      tokens: [...document.documentElement.style].filter(p => p.startsWith('--')).length,
      labelBg: /Слънце|Вятър|Мрежа/.test(document.body.textContent || ''),
      canvas: document.querySelectorAll('canvas').length,
      paths: document.querySelectorAll('path').length,
      movers: document.querySelectorAll('[class*=p], .particle, circle.mover, g.particle').length,
      kf: [...document.styleSheets].some(ss => { try { return [...ss.cssRules].some(r => r.type === 7); } catch { return false; } }),
    };
  });

  const anti = {
    getPointInJs: /getPointAtLength/.test(src),
    filterOnSvg: /filter\s*=\s*["']url\(#|feGaussianBlur|feDropShadow/.test(src),
    reducedMotion: /prefers-reduced-motion/.test(src),
  };

  const shot = path.join(ROOT, 'shots', `bakeoff-${slug}.png`);
  fs.mkdirSync(path.dirname(shot), { recursive: true });
  await page.screenshot({ path: shot, fullPage: false });
  await page.waitForTimeout(700);
  await page.screenshot({ path: shot.replace('.png', '-b.png'), fullPage: false });
  await page.close();

  rows.push({ slug, ...perf, ...dom, ...anti, errors: errs.length });
}

await browser.close();

const pad = (s, n) => String(s).padEnd(n);
console.log(pad('model', 22) + pad('fps', 6) + pad('worst', 7) + pad('mut/s', 8) + pad('nodes', 7) +
  pad('offset', 8) + pad('rm', 5) + pad('filter', 8) + pad('getPoint', 10) + 'err');
for (const r of rows) {
  console.log(pad(r.slug, 22) + pad(r.fps, 6) + pad(r.worst, 7) + pad(r.mutPerSec, 8) + pad(r.nodes, 7) +
    pad(r.hasOffsetPath ? 'yes' : 'no', 8) + pad(r.reducedMotion ? 'yes' : 'no', 5) +
    pad(r.filterOnSvg ? 'YES' : 'no', 8) + pad(r.getPointInJs ? 'YES' : 'no', 10) + r.errors);
}
fs.writeFileSync(path.join(ROOT, 'bakeoff-results.json'), JSON.stringify(rows, null, 2));
console.log('\nwrote bakeoff-results.json + shots/');
