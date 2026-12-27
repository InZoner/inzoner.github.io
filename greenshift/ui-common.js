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
  /* D1: icon sprite (It-s-Sam/energy-icons, MIT) is injected once for every page, before page scripts run. */
  if (window.ICONS_HTML && document.body && !document.getElementById('i-house')) {
    const d = document.createElement('div'); d.innerHTML = window.ICONS_HTML;   // safe: vendored static sprite (icons.js), no user input
    document.body.insertBefore(d.firstChild, document.body.firstChild);
  }

  /* D1: scene labels are HTML, not SVG <text>. The illustrations are viewBox-scaled, so SVG text shrank to
     6.6–9 px on a phone. Each label is a <span class="slabel" data-x data-y data-anchor> inside a
     .slabels layer laid over the drawing; its anchor is the same view-box coordinate the <text> had,
     mapped through the SVG's screen CTM. Type size comes from CSS (never below 11 px), so it does not
     scale with the canvas. Layout = measure all -> greedy collision avoidance (priority order, then
     vertical / horizontal nudges, clamped to the scene and kept off the clock / key / SoC overlays) ->
     write all transforms. Re-run on text change (MutationObserver), resize and font load.
     Page code keeps writing textContent / dataset.st to the same ids; colour = style.color. */
  const layers = new Map();          // scene -> {layer, svg}
  let rafId = 0;
  function layerFor(scene) {
    let L = layers.get(scene); if (L) return L.layer;
    let layer = scene.querySelector(':scope > .slabels');
    if (!layer) { layer = document.createElement('div'); layer.className = 'slabels'; scene.appendChild(layer); }
    const svg = scene.querySelector(':scope > svg');
    layers.set(scene, { layer, svg });
    new MutationObserver(schedule).observe(layer, { childList: true, characterData: true, subtree: true });
    if (window.ResizeObserver) new ResizeObserver(schedule).observe(scene);
    return layer;
  }
  function add(scene, o) {
    if (typeof scene === 'string') scene = document.querySelector(scene);
    const s = document.createElement('span');
    s.className = 'slabel' + (o.cls ? ' ' + o.cls : '');
    if (o.id) s.id = o.id;
    s.dataset.x = o.x; s.dataset.y = o.y; s.dataset.anchor = o.anchor || 'middle';
    if (o.pri != null) s.dataset.pri = o.pri;
    if (o.color) s.style.color = o.color;
    s.textContent = o.text || '';
    layerFor(scene).appendChild(s); schedule(); return s;
  }
  function schedule() { if (!rafId) rafId = requestAnimationFrame(() => { rafId = 0; layoutAll(); }); }
  const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  function layoutScene(scene, { layer, svg }) {
    const spans = [...layer.children].filter(s => s.classList.contains('slabel'));
    if (!spans.length || !svg) return;
    const m = svg.getScreenCTM(), sr = scene.getBoundingClientRect(), vr = svg.getBoundingClientRect();
    if (!m || !sr.width) return;
    const W = sr.width, H = Math.min(sr.height, vr.bottom - sr.top);
    // pass 1: read everything (no writes in between -> one layout)
    const obst = [...scene.querySelectorAll(':scope > .simclock, :scope > .socbars, :scope > .mapkey')]
      .filter(e => getComputedStyle(e).position === 'absolute' && e.getClientRects().length)
      .map(e => { const r = e.getBoundingClientRect(); return { x: r.left - sr.left - 2, y: r.top - sr.top - 2, w: r.width + 4, h: r.height + 4 }; });
    const items = spans.map((s, i) => {
      const x = +s.dataset.x, y = +s.dataset.y;
      const px = m.a * x + m.c * y + m.e - sr.left, py = m.b * x + m.d * y + m.f - sr.top;
      const w = s.offsetWidth, h = s.offsetHeight, a = s.dataset.anchor;
      const x0 = a === 'start' ? px : a === 'end' ? px - w : px - w / 2;
      return { s, i, w, h, x0, y0: py - h * 0.72, pri: +(s.dataset.pri || 0), hidden: !s.textContent.trim() };
    });
    // pass 2: place, highest priority first
    const placed = obst.slice(), out = [];
    items.slice().sort((p, q) => q.pri - p.pri || p.i - q.i).forEach(it => {
      if (it.hidden) { out.push([it, it.x0, it.y0, 0]); return; }
      const g = it.h + 2, cands = [];
      for (const dy of [0, -1, 1, -2, 2, -3, 3]) for (const dx of [0, -0.6, 0.6, -1.1, 1.1])
        cands.push([it.x0 + dx * it.w, it.y0 + dy * g, Math.abs(dy) * 2 + Math.abs(dx)]);
      let best = null;
      for (const [cx, cy, cost] of cands) {
        const b = { x: Math.max(2, Math.min(cx, W - it.w - 2)), y: Math.max(2, Math.min(cy, H - it.h - 2)), w: it.w, h: it.h };
        let ov = 0; for (const p of placed) if (hit(b, p)) ov += Math.min(b.x + b.w, p.x + p.w) - Math.max(b.x, p.x);
        const score = ov * 100 + cost;
        if (!best || score < best.score) best = { b, score, ov };
        if (ov === 0) break;
      }
      placed.push(best.b); out.push([it, best.b.x, best.b.y, best.ov]);
    });
    // pass 3: write
    for (const [it, x, y, ov] of out) {
      const t = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`;
      if (it.s.style.transform !== t) it.s.style.transform = t;
      it.s.classList.toggle('collide', ov > 0);
    }
  }
  function layoutAll() { layers.forEach((v, scene) => { if (scene.isConnected) layoutScene(scene, v); }); }
  /* adopt labels that are already in the page markup (index / city) */
  function adopt() {
    document.querySelectorAll('.scene > .slabels').forEach(l => layerFor(l.parentElement));
    schedule();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', adopt); else adopt();
  addEventListener('load', schedule);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(schedule);
  window.GSSceneLabels = { add, layout: layoutAll, schedule };
  window.GSSceneText = { fit: layoutAll };   // A1 name kept for callers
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
