# GreenShift — тристепенна симулация на зелени технологии
### Proposal / research dossier — 2026-12-15

## 0. Reality check on the target
- `https://inzoner.github.io/` → **404** (no root hub exists yet).
- `https://inzoner.github.io/shumen/` → 200 (project subpath works).
- ⇒ Two deliverables: (a) build the portfolio **root hub** page; (b) build GreenShift as its flagship project, served at `/greenshift/`. Same static, no-backend, no-account, offline-true pattern as shumen.

## 1. What already exists (so we don't clone it)
- **Green with Energy** (itch): city grid puzzler, solar/wind/hydro + battery, leaderboard. Fake-ish physics, no house level, no country.
- **Powerstate / GridInc / gridbuilder.space**: city tycoon grids, stability meter is a toy index. No house economics, no national data.
- **electrobillion** (Rust/WASM, App Store): beautiful, city-only, econ-heavy, not local, not classroom.
- **OpenEnergyMonitor tools** (open source): the *serious* physics — dynamic heat-pump simulator, household co-benefit explorer, UK grid simulator, LCOE, storage simulator. Deep but fragmented, engineer-facing, no unified 3-level game, UK-centric.

**The gap we own:** none of them run **house → city → country on one engine with real Bulgarian data and cross-level consequences**, in a form a teacher can project in class. That is the differentiator, and it's exactly the user's stated “swiss army knife” instinct — one process, reused across scales.

## 2. Verified data we can bake in (evidence, not vibes)
- **PVGIS (JRC/EU), Lovech 43.13N 24.71E, 1 kWp, 14% loss** → **1086 kWh/kWp/yr**.
  Monthly kWh/kWp: Jan 37 · Feb 52 · Mar 83 · Apr 109 · May 129 · Jun 141 · Jul 154 · Aug 140 · Sep 100 · Oct 70 · Nov 40 · Dec 31.
  → **The engine's signature lesson:** PV output troughs in December exactly when the heat pump's demand peaks. Seasonal mismatch is the whole point, and it's real for our location.
- **Bulgaria 2025 (Ember):** 38.1 TWh generated; **nuclear 39.0%**, coal 22.6%, solar 18.2%; demand 36.8 TWh; **275 gCO2/kWh**. Baseline for Level 3.
- Ground-source heat pump SPF ≈ **4–5** (vs air-source ≈ 2.5–3.5) — the realistic edge the house level must show.
- Battery round-trip ≈ 90%; EV usable pack ≈ 40–75 kWh; Li-ion grid BESS 2–4 h duration typical.

## 3. Architecture — one engine, three zooms
Single tick loop `balance(Δt)`: every level is an energy balance (generation − demand − losses → surplus/deficit → storage/frequency). Levels change **time scale, assets, and toggles**, not the physics.

```
Level 1  HOUSE     Δt = 15 min, 1 year loop   → kWh, COP, €, comfort
Level 2  CITY      Δt = 1 h,    1 winter week → MW, frequency, blackout risk
Level 3  COUNTRY   Δt = 1 h,    1 year        → TWh, gCO2/kWh, adequacy, €
```

### Level 1 — House (Дом)
Assets: borehole ground-source heat pump, rooftop PV, home battery, EV (V2H), grid.
Toggles: season/weather · insulation U-value · indoor setpoint · HP source ground/air · PV kWp · battery kWh · EV home/away · V2H on/off · tariff flat/ToU.
Readouts: self-consumption %, self-sufficiency %, live COP, comfort (°C missed = red), bill (BGN), CO2, mini duck-curve strip.
**Signature mechanic:** real PVGIS December trough vs heat-pump winter peak → forces import unless EV-V2H + battery sized right.

### Level 2 — Small city (~100k, Lovech-shaped)
Assets: solar farm, wind, small hydro, **grid-scale BESS**, gas peaker, CHP, district heating, aggregated houses (Level-1 rolled up).
Toggles: renewable share sliders · added BESS MWh · demand response · EV fleet V2G · weather scenario (**cold-dark lull / Dunkelflaute**) · import cap.
Readouts: unmet demand (blackout risk), **frequency deviation + inertia meter**, gCO2/kWh, dispatch cost.
**Signature mechanic:** survive a winter Dunkelflaute week; the duck curve and the frequency meter make storage and dispatchable capacity tangible.

### Level 3 — Country (Bulgaria, real 2025 baseline)
Assets: Kozloduy nuclear (2×1000 MW), Maritsa-East coal, Chaira pumped hydro, big solar (18%), hydro, wind, interconnectors (RO/GR/TR), BESS.
Toggles: nuclear/SMR buildout · **coal retirement date** · solar/wind GW · interconnector imports · storage buildout · heat-pump electrification % · EV adoption % · hydrogen.
Readouts: annual TWh, gCO2/kWh (start at 275), import dependence, adequacy margin, household bill, land use, air quality (PM2.5).
**Signature mechanic:** retire coal too fast → adequacy/inertia risk; keep it → 275 g/kWh and PM2.5. The trade-off is the lesson.

## 4. The cross-level coupling (this is the product)
Decisions flow both ways and persist in one scorecard (bill + gCO2 + comfort/health):
- **Country → House:** coal retirement and dynamic tariffs change the house's carbon and bill.
- **House → City:** heat-pump & EV adoption drives city winter peak and V2G availability.
- **City → Country:** BESS buildout improves national adequacy margin.
No existing simulator links scales like this. It converts “toggles” into a systems-thinking lesson instead of three disconnected toys.

## 5. “Technologies in action” — literal depiction (the ask)
Don't show bars only — **animate the flows**: heat rising from the ground loop into the house; electrons streaming along wires coloured by carbon intensity; water through the turbine; battery charge ripple. Sky/river/forest visibly change with air quality and hydro level. This satisfies “show the technologies in action” and is cheap to do with SVG + requestAnimationFrame.

## 6. Environment feedback panel (shared across levels)
PM2.5 air quality · CO2 (g/kWh live) · land use · water use · nuclear waste (small, tracked honestly) · noise (wind). One honest dashboard, semantic colours, no fake “eco score”.

## 7. Classroom / pedagogy layer (ties to your teaching role)
- Each toggle carries a one-line **“Защо”** explainer.
- **Predict-before-run** prompt before each scenario (retrieval practice).
- **Teacher mode:** 5 preset scenarios (baseline / coal exit / dunkelflaute / heat-pump rollout / 100% RES attempt).
- **Bilingual BG/EN** toggle; **offline**, **no accounts**, **no data** — same doctrine as shumen.
- Primary display target = **projector** (large, high-contrast) then mobile.

## 8. Tech & delivery
- **Static:** HTML + vanilla JS + Canvas/SVG. No backend, no build step required, no CDN (offline-true).
- Simulation core as one ES module reused by all three levels; PVGIS year + load/temp profiles baked in as JSON.
- **Design:** reuse `design-system-pipeline` tokens + `web-design-trends` rules (dark-mode-first, one brand hue, one icon set, computed WCAG AA, no purple-gradient AI look).
- **Hosting:** GitHub Pages — root hub at `/`, simulation at `/greenshift/`; shumen links from the hub.
- Data provenance footer on each level (PVGIS, Ember, ENTSO-E) — credibility for a portfolio piece aimed at educators/judges.

## 9. Build order
1. Root hub page + `/greenshift/` scaffold. (½ day)
2. Simulation engine + Level 1 House with real PVGIS year. (2–3 days)
3. Level 2 City + frequency/inertia + Dunkelflaute scenario. (2–3 days)
4. Level 3 Country with BG baseline + coal-retirement mechanic. (2 days)
5. Coupling + shared scorecard + teacher presets + bilingual. (2 days)
6. Design pass, WCAG verify, projector + mobile screenshots, ship.

## 10. Naming
**GreenShift** (subtitle: „Зелените технологии в действие“). Alt: „Волт / Volt“, „Мрежа / Gridscape“. Recommend GreenShift — sharp, EN-friendly for portfolio, neutral for BG audience.

## Open decisions for Ivan
- Country level: fix to **Bulgaria** (recommended, credible + local) vs generic.
- Scope of Level 1 first release: include **V2H** or defer? (recommend include — it's the memorable hook).
- Physics fidelity: **classroom-honest** (real numbers, simplified dynamics) vs research-grade. Recommend classroom-honest.
