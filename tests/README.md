# GreenShift contract tests

Headless tests that drive the real page in Chromium and assert, for **every control**, both the
number it must change and the visual/animation state it must produce. They exist because two
classes of bug shipped silently before:

- **wiring bugs** (a toggle wrote to `state.sys[undefined]`, so the UI snapped back to its old value), and
- **accounting bugs** (V2G energy counted three times: V2H saving + wear + revenue).

A click test catches the first; the invariant tests catch the second.

## Status

**55 checks, all passing.** Headless Chromium throttles `requestAnimationFrame` to ~1 fps,
so animation assertions drive the real particle stepper via `window.GS.tick()` instead of sleeping on
wall-clock time — deterministic on CI and locally.

## Run

```bash
npm install          # playwright-core only (no browser download — it uses the local Chromium)
npm test             # headless
HEADED=1 npm test    # watch it happen
```

Overrides: `PORT=8781`, `CHROME=/path/to/chrome` (default: the Playwright chromium already on this box).

## What is covered

**Boot / integrity** — page boots with zero JS errors, 6 city datasets, 4 missions.

**Physics invariants over all 8 760 hours**
- per-hour energy balance: `pv + wind + import + discharge ≥ load + export + v2g + charge`
  (losses may only ever *reduce* the surplus — a negative residual is a bug);
- ledger identity: recomputing the annual cost from the hourly arrays must equal the reported bill;
- ranges: autonomy ∈ [0,100], wear ≥ 0.

**Every system toggle** — Solar, Wind, Heat pump, Battery, Car:
click → checkbox flips → the specific number changes → the specific visual changes
(`pvGen = 0`, `hpEl ≈ heat` at COP 1, `battFlow = 0`, `v2h = v2g = 0`, dimmed panels/hidden unit/…).

**Every appliance toggle** — boiler ≈ +1500 kWh/yr, AC ≈ +900, cooking ≈ +700 (×weather-shaped profile).

**Every slider** — PV 0 → no production; battery 0 → 20 kWh raises autonomy; wind 0 → no wind yield.

**Every select** — city (Lovech vs Plovdiv yield differs), orientation (E-W < South),
terrain (urban ≤ open), emitter (radiators > floor heating electricity).

**Tariff / CAPEX / stress** — net metering lowers the bill; CAPEX row appears with a payback;
cold-winter stress raises the bill; V2G off → zero V2G energy.

**Animation & direction**
- 19:00 winter → label "· → мрежа", **gold** car→house particles and **green** export particles;
- 01:00 → label "· ← заряд", **red** import particles;
- summer noon → yellow PV particles; wind off → no teal particles.

**UX** — missions render pass/fail, 📌 pin captures a snapshot and shows deltas,
🔗 shared URL restores an identical bill, projector mode hides controls, EN/BG switch, ⓘ tooltip opens.

## Adding a test

Most controls need three lines in the matching section:

```js
await setToggle('sysFoo', false);        // or setRange / setSelect / setNum
const s = await snap();
ok('foo off → bar = 0', s.bar === 0, String(s.bar));
```

Animation checks go through `goHour(day, localHour)` (day is the 0-based day of the baked
non-leap year), then `particles()` which returns a map of particle colour → count at >0.3 opacity.
Colour meaning: `#ffd166` car giving back, `#4dabf7` battery/car charging, `#e5484d` grid import,
`#3ddc84` grid export, `#ffd93d` solar, `#ff9f43` heat, `#8ffaea` wind.
