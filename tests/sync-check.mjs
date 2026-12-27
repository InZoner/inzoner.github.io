#!/usr/bin/env node
/**
 * Sync guard: the portfolio repo must carry the exact same simulation sources as
 * the authoring folder ~/projects/green-sim. A stale copy silently disables
 * features (this is how the battery pool went missing in production).
 *
 * Run: npm run sync:check      (exit 1 on drift, 0 when identical)
 *      npm run sync           (copy the authoring sources into greenshift/)
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = process.env.GS_SRC || path.resolve(ROOT, '..', 'green-sim');
const DST = path.join(ROOT, 'greenshift');
const FILES = ['sim-core.js', 'level3.js', 'level3.html', 'city.js', 'city.html',
  'app.js', 'index.html', 'styles.css', 'data-bg.js', 'map-bg.js', 'data.js', 'icons.js',
  // runtime files that a stale copy silently removes: the i18n dictionary is
  // fetched by every page, motion.js drives the animation contract, ui-common.js
  // injects the icon sprite and the label layer, tokens.css/learn-goals.js are
  // loaded from the HTML.
  'i18n-dict.js', 'motion.js', 'ui-common.js', 'tokens.css', 'learn-goals.js'];

const hash = p => crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex');
const copy = process.argv.includes('--fix');

if (!fs.existsSync(SRC)) {
  console.log(`(skipped) authoring folder not found: ${SRC}`);
  process.exit(0);
}

const drift = [];
for (const f of FILES) {
  const a = path.join(SRC, f), b = path.join(DST, f);
  if (!fs.existsSync(a)) continue;
  if (!fs.existsSync(b)) { drift.push(`${f}: missing in greenshift/`); if (copy) fs.copyFileSync(a, b); continue; }
  if (hash(a) !== hash(b)) { drift.push(`${f}: differs`); if (copy) fs.copyFileSync(a, b); }
}

if (!drift.length) { console.log(`✓ ${FILES.length} sources in sync`); process.exit(0); }
if (copy) { console.log('copied:\n  ' + drift.join('\n  ')); process.exit(0); }
console.error('✗ source drift (run `npm run sync`):\n  ' + drift.join('\n  '));
process.exit(1);
