/* GreenShift motion kit (A1, 27.12.2026) — shared by all three levels.
 * Contract (reports/design/MOTION.md):
 *  - Particles: CSS offset-path + keyframes `gsFlow` (opacity 0 at 0 % and 100 %, so nothing pops),
 *    per-particle depth tier (3 speed tiers x jitter, size, peak opacity), lateral offset, phase and a
 *    start delay. Speed and direction are never written into animation-duration (that restarts the
 *    phase and makes dots jump): they are Web-Animations playbackRate, eased toward the target.
 *  - Rotors: one CSS `gsSpin` (1 rev / s at rate 1); the rate approaches the target with a first-order
 *    lag, time constant --tau-rotor (1.2 s) — inertia, not a snap.
 *  - Numbers: GSMotion.watchNumbers(selector) tweens every figure inside the matched elements over
 *    --dur-value (400 ms) when the page writes new text, and sets the unit as a quiet suffix span.
 *    The final textContent is byte-identical to what the page wrote (tests read it).
 *  - Everything is a no-op under prefers-reduced-motion (the CSS removes the animations).
 * Only transform / opacity / offset-distance are animated; no position is ever rounded.
 */
(function () {
  'use strict';
  const RM = window.matchMedia ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
  const reduced = () => RM.matches;
  const css = getComputedStyle(document.documentElement);
  const msVar = (name, dflt) => { const v = (css.getPropertyValue(name) || '').trim();
    if (!v) return dflt; return v.endsWith('ms') ? parseFloat(v) : v.endsWith('s') ? parseFloat(v) * 1000 : dflt; };
  const TAU_ROTOR = msVar('--tau-rotor', 1200) / 1000;
  const DUR_VALUE = msVar('--dur-value', 400);

  /* deterministic variety: mulberry32 */
  function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  const hash = str => { let h = 2166136261; for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619); return h >>> 0; };

  /* depth tiers: far = slower, smaller, dimmer (parallax); near = faster, larger, brighter */
  const TIERS = [
    { name: 'far',  m: 1.38, r: 0.70, a: 0.50 },
    { name: 'mid',  m: 1.00, r: 1.00, a: 0.80 },
    { name: 'near', m: 0.76, r: 1.24, a: 1.00 },
  ];

  /* ---------- one shared ticker, alive only while something is converging ---------- */
  const jobs = new Set(); let ticking = false, lastT = 0;
  function kick() { if (ticking) return; ticking = true; lastT = performance.now(); requestAnimationFrame(frame); }
  function frame(t) {
    const dt = Math.min(0.1, Math.max(0, (t - lastT) / 1000)); lastT = t;
    for (const j of [...jobs]) { if (j.step(dt, t) === false) jobs.delete(j); }
    if (jobs.size) requestAnimationFrame(frame); else ticking = false;
  }

  /* ---------- rate controller over a set of CSS animations ---------- */
  class Rate {
    constructor(getEls, tau) { this.getEls = getEls; this.tau = tau; this.cur = 1; this.target = 1; this.anims = []; this.sig = ''; }
    collect() {
      const els = this.getEls(); const out = [];
      for (const el of els) for (const a of el.getAnimations()) out.push(a);
      this.anims = out; return out;
    }
    apply(v) {
      let anims = this.anims;
      if (!anims.length || anims.some(a => a.playState === 'idle')) anims = this.collect();
      for (const a of anims) {
        // Reverse = negative playbackRate. An infinite animation played backwards still stops at t = 0,
        // so bank whole iterations ahead first: same phase on screen, an hour of headroom.
        if (v < 0 && (a.currentTime || 0) < 6e5) {
          const d = a.effect && a.effect.getComputedTiming().duration;
          if (d > 0) a.currentTime = (a.currentTime || 0) + Math.ceil(3.6e6 / d) * d;
        }
        if (a.playbackRate !== v) a.playbackRate = v;
        if (a.playState === 'finished') { try { a.play(); } catch (e) { /* keep last frame */ } }
      }
    }
    set(v, immediate) {
      if (reduced()) return;
      this.target = v;
      if (immediate) { this.cur = v; this.apply(v); return; }
      jobs.add(this); kick();
    }
    step(dt) {
      const k = 1 - Math.exp(-dt / this.tau);
      this.cur += (this.target - this.cur) * k;
      if (Math.abs(this.target - this.cur) < 0.002) this.cur = this.target;
      this.apply(this.cur);
      return this.cur !== this.target;
    }
  }

  /* ---------- particles ---------- */
  const NS = 'http://www.w3.org/2000/svg';
  /**
   * Build n particles on path d inside parent (an SVG <g>).
   * opts: {n, r, fill, cls, seed, dur (base seconds), spread (lateral px), halo:{parent, r, fill}}
   * Returns {core:[], halo:[], flow:Rate}
   */
  function particles(parent, d, opts) {
    const o = Object.assign({ n: 6, r: 3.4, dur: 2.4, spread: 1.6, cls: 'gs-p', seed: 1 }, opts || {});
    const R = rng(o.seed || hash(d));
    const core = [], halo = [];
    const order = []; for (let i = 0; i < o.n; i++) order.push(i % 3);
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    for (let i = 0; i < o.n; i++) {
      const tier = TIERS[order[i]];
      const m = tier.m * (0.93 + R() * 0.14);                 // speed tier x ±7 % jitter
      const size = o.r * tier.r * (0.9 + R() * 0.2);
      const peak = tier.a * (0.85 + R() * 0.15);
      const dy = (R() * 2 - 1) * o.spread;                    // lateral offset: not beads on one wire
      const phase = (i + R() * 0.7) / o.n;                    // spaced, not evenly
      const start = R() * 0.9;                                // staggered entry (s)
      const delay = (start - phase * o.dur * m).toFixed(3) + 's';
      const mk = (into, rad, fill, extraCls) => {
        const c = document.createElementNS(NS, 'circle');
        c.setAttribute('r', rad.toFixed(2));
        if (fill) c.setAttribute('fill', fill);
        c.setAttribute('class', o.cls + (extraCls ? ' ' + extraCls : ''));
        c.style.offsetPath = 'path("' + d + '")';
        c.style.setProperty('--m', m.toFixed(3));
        c.style.setProperty('--a', peak.toFixed(2));
        c.style.setProperty('--dy', dy.toFixed(2) + 'px');
        c.style.setProperty('--k', phase.toFixed(3));      // reduced-motion resting place
        c.style.animationDelay = delay;
        c.dataset.tier = tier.name;
        into.appendChild(c); return c;
      };
      core.push(mk(parent, size, o.fill));
      if (o.halo) halo.push(mk(o.halo.parent, size * (o.halo.k || 1.9), o.halo.fill || 'url(#dotGlow)', 'gs-halo'));
    }
    const all = core.concat(halo);
    const flow = new Rate(() => all, 0.35);
    return { core, halo, all, flow };
  }

  /* ---------- rotor with inertia ---------- */
  function rotor(el, opts) {
    const o = Object.assign({ tau: TAU_ROTOR }, opts || {});
    const r = new Rate(() => [el], o.tau);
    r.cur = 0; r.target = 0;
    if (!reduced()) { requestAnimationFrame(() => r.apply(0)); }
    return { set: v => r.set(v), get rate() { return r.cur; }, get target() { return r.target; } };
  }

  /* ---------- numbers: tween + quiet unit suffix ---------- */
  const NUM = /([+\-\u2212]?)(\d{1,3}(?:[\u00a0\u202f ]\d{3})+|\d+)(?:([.,])(\d+))?/g;
  function parse(str) {
    const toks = []; let last = 0, m; const parts = [];
    NUM.lastIndex = 0;
    while ((m = NUM.exec(str))) {
      parts.push(str.slice(last, m.index));
      const grp = (m[2].match(/[\u00a0\u202f ]/) || [''])[0];
      const intDigits = m[2].replace(/[\u00a0\u202f ]/g, '');
      const sign = m[1] === '-' || m[1] === '\u2212' ? -1 : 1;
      const dec = m[4] || '';
      toks.push({ raw: m[0], signCh: m[1], sign, grp, sep: m[3] || '', dec: dec.length,
        v: sign * parseFloat(intDigits + (dec ? '.' + dec : '')) });
      parts.push(null); last = m.index + m[0].length;
    }
    parts.push(str.slice(last));
    return { toks, parts, skel: parts.map(p => p === null ? '#' : p).join('') };
  }
  function fmtLike(v, t) {
    const neg = v < 0 && Math.abs(v) >= Math.pow(10, -t.dec) / 2;
    let s = Math.abs(v).toFixed(t.dec);
    let [i, f] = s.split('.');
    if (t.grp) i = i.replace(/\B(?=(\d{3})+(?!\d))/g, t.grp);
    const signCh = neg ? '\u2212' : (t.signCh === '+' ? '+' : '');   // G5: tween frames use the same U+2212 minus as the final text
    return signCh + i + (f !== undefined ? (t.sep || '.') + f : '');
  }
  const watched = new Map();   // el -> state
  let mo = null;
  function render(el, st, parsed, values) {
    // build once per skeleton: text runs -> span.u, numbers -> span.n
    if (st.skel !== parsed.skel || !st.nodes) {
      el.textContent = '';
      st.nodes = [];
      parsed.parts.forEach((p, idx) => {
        if (p === null) { const s = document.createElement('span'); s.className = 'n'; el.appendChild(s); st.nodes.push(s.appendChild(document.createTextNode(''))); }
        else if (p) { const s = document.createElement('span'); s.className = p.trim() ? 'u' : 'sp'; s.textContent = p; el.appendChild(s); }
      });
      st.skel = parsed.skel;
    }
    parsed.toks.forEach((t, i) => { const txt = values ? fmtLike(values[i], t) : t.raw; if (st.nodes[i].data !== txt) st.nodes[i].data = txt; });
    if (mo) mo.takeRecords();
  }
  function onChange(el) {
    const st = watched.get(el); if (!st) return;
    const text = el.textContent;
    if (text === st.final) return;
    const p = parse(text);
    const canTween = !reduced() && st.shown && st.shown.skel === p.skel && p.toks.length && st.shown.toks.length === p.toks.length;
    const now = performance.now();
    const from = canTween ? (st.vals || st.shown.toks.map(t => t.v)) : null;
    st.final = text;
    st.nodes = null;   // the page replaced our spans with its own text: rebuild them
    if (!p.toks.length) { st.skel = null; st.nodes = null; st.shown = p; st.vals = null; if (mo) mo.takeRecords(); return; }
    if (!canTween || from.every((v, i) => v === p.toks[i].v)) {
      render(el, st, p, null); st.shown = p; st.vals = p.toks.map(t => t.v); jobs.delete(st.job); return;
    }
    // if updates arrive faster than the tween, finish within the update interval (never lag behind play)
    const dur = Math.max(120, Math.min(DUR_VALUE, st.lastAt ? now - st.lastAt : DUR_VALUE));
    st.lastAt = now;
    // G5: a figure tweening down across 1 000 keeps its thousands group until it lands (no "1100" frames)
    p.toks.forEach((t, i) => { const o = st.shown && st.shown.toks[i]; if (!t.grp && o && o.grp) t.grp = o.grp; });
    render(el, st, p, from);   // put the old figures back in the new skeleton
    const t0 = now, to = p.toks.map(t => t.v); let lastWrite = 0;
    jobs.delete(st.job);
    st.job = { step: (dt, t) => {
      const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);   // ease-out cubic
      st.vals = from.map((v, i) => v + (to[i] - v) * e);
      if (k >= 1) { render(el, st, p, null); st.shown = p; st.vals = to; return false; }
      if (t - lastWrite >= 32) { render(el, st, p, st.vals); lastWrite = t; }   // ≤ 30 writes/s per figure
      return true;
    } };
    st.shown = p; jobs.add(st.job); kick();
  }
  function watchNumbers(selector, root) {
    const els = (root || document).querySelectorAll(selector);
    if (!mo) mo = new MutationObserver(recs => {
      const hit = new Set();
      for (const r of recs) { let n = r.target; while (n && !watched.has(n)) n = n.parentNode; if (n) hit.add(n); }
      hit.forEach(onChange);
    });
    els.forEach(el => {
      if (watched.has(el)) return;
      const st = { final: null, shown: null, vals: null, skel: null, nodes: null, job: null, lastAt: 0 };
      watched.set(el, st);
      mo.observe(el, { childList: true, characterData: true, subtree: true });
      onChange(el);
    });
  }

  window.GSMotion = { particles, rotor, watchNumbers, reduced, rng, hash, TIERS,
    _debug: () => ({ jobs: jobs.size, watched: watched.size }) };
})();
