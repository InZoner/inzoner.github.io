# Vendored fonts — licences

All three families are under the **SIL Open Font License, Version 1.1** (full texts next to this file).
They may be bundled, subset and redistributed with the app. They may not be sold on their own.
Under the OFL, a modified version must not use the Reserved Font Name. The only modification here is
subsetting to woff2. The files keep their original family names, as the OFL FAQ allows for
subsets distributed with a document or app.

| file | family / style | source | licence | copyright |
|---|---|---|---|---|
| `Spectral-Medium.woff2` | Spectral 500 | github.com/google/fonts `ofl/spectral/Spectral-Medium.ttf` | OFL 1.1 (`OFL-Spectral.txt`) | 2017 The Spectral Project Authors (Production Type) |
| `Spectral-MediumItalic.woff2` | Spectral 500 italic | same repo, `Spectral-MediumItalic.ttf` | OFL 1.1 | same |
| `InterTight-var.woff2` | Inter Tight, variable wght 100–900 | same repo, `ofl/intertight/InterTight[wght].ttf` | OFL 1.1 (`OFL-InterTight.txt`) | 2022 The Inter Project Authors |
| `IBMPlexMono-Regular.woff2` | IBM Plex Mono 400 | same repo, `ofl/ibmplexmono/IBMPlexMono-Regular.ttf` | OFL 1.1 (`OFL-IBMPlexMono.txt`) | 2017 IBM Corp., Reserved Font Name "Plex" |
| `IBMPlexMono-Medium.woff2` | IBM Plex Mono 500 | same repo, `IBMPlexMono-Medium.ttf` | OFL 1.1 | same |

How the files were made (27.12.2026). Every OpenType layout feature was kept, including `tnum`,
`lnum` and `zero`:

```
pyftsubset <font>.ttf --flavor=woff2 --layout-features='*' \
  --unicodes="U+0000-024F,U+0300-036F,U+0400-04FF,U+2000-206F,U+2070-209F,U+20AC,U+2116,U+2122,U+2190-21FF,U+2212,U+2248,U+2264,U+2265,U+25B2,U+25BC,U+2713"
```

The ranges cover Latin, Latin Extended A/B, Cyrillic (including Bulgarian forms), general punctuation,
super- and subscripts (the ₂ in CO₂), €, №, arrows, −, ≈, ≤, ≥, ▲, ▼ and ✓. The pages make no network
requests for fonts. `@font-face` is in `tokens.css`, with `font-display:swap`.
