/* GreenShift — shared UI helpers (G3). Presentation only: no simulation state is read or written here.
 *  GSAxis.set(svg, spec)   chart tick values as HTML laid over the SVG. The charts use viewBox scaling
 *                          (preserveAspectRatio="none"), so SVG <text> shrinks to 4–9 px on narrow screens.
 *                          HTML labels stay at the 12 px type floor at every width.
 *  GSStatus.set(el, st)    one urgency scale for every state label: 'ok' | 'warn' | 'crit' (tokens --st-*).
 *  GSClock.set(h, d, mo)   the quiet "simulation time" readout inside each scene.
 */
(function () {
  const loc = () => (document.documentElement.lang === 'en' ? 'en-GB' : 'bg-BG');
  const num = (v, d) => v.toLocaleString(loc(), { minimumFractionDigits: d, maximumFractionDigits: d });
  /* rounded, unit-aware tick label: decimals follow the tick step, unit only on the top tick */
  function tickLabels(values, unit) {
    const step = values.length > 1 ? Math.abs(values[1] - values[0]) : Math.abs(values[0] || 1);
    const d = step >= 10 ? 0 : step >= 1 ? (Number.isInteger(step) ? 0 : 1) : step >= 0.1 ? 1 : 2;
    return values.map((v, i) => num(v, d) + (i === values.length - 1 && unit ? '\u00a0' + unit : ''));
  }
  window.GSAxis = {
    tickLabels,
    /* spec: { W, H, y: [[yUser, label, major]], x: [[xUser, label]], note } */
    set(svg, spec) {
      if (!svg) return;
      let wrap = svg.parentElement;
      if (!wrap.classList.contains('plot')) {
        wrap = document.createElement('div'); wrap.className = 'plot';
        svg.parentNode.insertBefore(wrap, svg); wrap.appendChild(svg);
      }
      let lay = wrap.querySelector(':scope > .axis');
      if (!lay) { lay = document.createElement('div'); lay.className = 'axis'; wrap.appendChild(lay); }
      const pct = (a, b) => (a / b * 100).toFixed(2) + '%';
      // safe: every label is a locally formatted number + a fixed unit string from page code, never user input
      lay.innerHTML =
        (spec.y || []).map(([y, t, major, cls]) =>
          `<span class="ytick${major ? '' : ' minor'}${cls ? ' ' + cls : ''}${y / spec.H < 0.12 ? ' below' : ''}" style="top:${pct(y, spec.H)}">${t}</span>`).join('') +
        (spec.x || []).map(([x, t]) => `<span class="xtick" style="left:${pct(x, spec.W)}">${t}</span>`).join('') +
        (spec.note ? `<span class="axnote">${spec.note}</span>` : '');
      wrap.classList.toggle('hasx', !!(spec.x && spec.x.length));
    },
  };
  window.GSStatus = {
    /* el keeps its own text; only the urgency colour/marker changes. ok = quiet (no colour). */
    set(el, st) { if (!el) return; el.style.color = ''; el.dataset.st = st || 'ok'; },
    /* storage state of charge (%) -> urgency. <2 % is the existing "изтощена/празна" threshold. */
    soc(pct) { return pct < 2 ? 'crit' : pct < 15 ? 'warn' : 'ok'; },
  };
  const MON = { bg: ['яну', 'фев', 'мар', 'апр', 'май', 'юни', 'юли', 'авг', 'сеп', 'окт', 'ное', 'дек'],
    en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] };
  const SEASON = { bg: ['зима', 'пролет', 'лято', 'есен'], en: ['winter', 'spring', 'summer', 'autumn'] };
  /* A1: scene labels live inside viewBox-scaled illustrations, so their rendered size shrinks with the
     canvas. Grow each label toward the 12 px floor (rendered = font-size x CTM scale), capped at 1.6x
     its drawn size so it never swamps the drawing; re-fit on resize. Presentation only. */
  function fitSceneText() {
    document.querySelectorAll('.scene svg text').forEach(t => {
      if (!t.dataset.fs0) t.dataset.fs0 = String(parseFloat(getComputedStyle(t).fontSize) || 12);
      const base = +t.dataset.fs0, m = t.getScreenCTM(); if (!m || !m.a) return;
      const want = 12.4 / Math.abs(m.a);
      const fs = want > base ? Math.min(want, base * 1.6) : base;
      t.style.fontSize = fs.toFixed(2) + 'px';
    });
  }
  let fitT = 0;
  addEventListener('load', fitSceneText);
  addEventListener('resize', () => { clearTimeout(fitT); fitT = setTimeout(fitSceneText, 150); });
  window.GSSceneText = { fit: fitSceneText };
  window.GSClock = {
    /* h = hour of day, d = day of month, mo = month 0..11 — all taken from the simulation's own hour index */
    set(h, d, mo, lang) {
      const el = document.getElementById('simClock'); if (!el) return;
      const L = lang === 'en' ? 'en' : 'bg', s = SEASON[L][Math.floor(((mo + 1) % 12) / 3)];
      el.querySelector('.k').textContent = L === 'en' ? 'Simulation time' : 'Симулационно време';
      el.querySelector('.v').textContent = `${String(h).padStart(2, '0')}:00 · ${d} ${MON[L][mo]} · ${s}`;
    },
  };
})();
