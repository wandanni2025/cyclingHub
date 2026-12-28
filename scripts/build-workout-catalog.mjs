#!/usr/bin/env node
/**
 * Build slim indexed workout catalog from src/data/workouts.json.
 *
 * Outputs:
 *   - public/data/workouts-index.json  (lightweight metadata + compact preview bars)
 *   - public/data/chunks/<chunk>.json  (full blocks & description keyed by workout id)
 *
 * Eliminates the 3.24 MB synchronous JSON import from the main JS bundle so domestic
 * users get sub-second initial load while retaining all 1,390+ workouts.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const srcPath = path.join(rootDir, 'src', 'data', 'workouts.json');
const outDir = path.join(rootDir, 'public', 'data');
const chunksDir = path.join(outDir, 'chunks');

fs.mkdirSync(chunksDir, { recursive: true });
for (const oldFile of fs.readdirSync(chunksDir)) {
  if (oldFile.endsWith('.json')) {
    fs.unlinkSync(path.join(chunksDir, oldFile));
  }
}

const raw = JSON.parse(fs.readFileSync(srcPath, 'utf-8'));

// Chunk mapping keeps each detail file small (~150-550 KB raw)
function getChunkName(category) {
  const map = {
    vo2max: 'vo2max',
    threshold: 'threshold',
    endurance: 'endurance',
    sweetspot: 'sweetspot',
    anaerobic: 'anaerobic',
  };
  return map[category] || 'other';
}

// Compact preview bars for WorkoutBarChart thumbnails:
// Array of [duration_s, powerLow, powerHigh, isFreeRide(0|1)], capped at 36 bars for fast initial load.
function buildPreviewBars(blocks) {
  const clean = [];
  for (const b of blocks || []) {
    const dur = Number(b.duration) || 0;
    if (dur <= 0) continue;
    const isFree = b.type === 'FreeRide' ? 1 : 0;
    const low = Math.round((b.powerLow ?? b.power ?? 0) * 100) / 100;
    const high = Math.round((b.powerHigh ?? b.power ?? low) * 100) / 100;
    const prev = clean[clean.length - 1];
    if (
      prev &&
      prev[3] === isFree &&
      prev[1] === prev[2] &&
      low === high &&
      Math.abs(prev[1] - low) < 0.01
    ) {
      prev[0] += dur;
    } else {
      clean.push([dur, low, high, isFree]);
    }
  }
  if (clean.length <= 36) return clean;
  // Bucket into 36 time-proportional visual bars preserving peak shape
  const totalDur = clean.reduce((s, x) => s + x[0], 0);
  const bucketDur = totalDur / 36;
  const res = [];
  let accDur = 0;
  let maxP = 0;
  let minP = 99;
  let freeDur = 0;
  for (const [d, lo, hi, fr] of clean) {
    accDur += d;
    maxP = Math.max(maxP, lo, hi);
    minP = Math.min(minP, lo, hi);
    if (fr) freeDur += d;
    if (accDur >= bucketDur) {
      const val = Math.round(((maxP + minP) / 2) * 100) / 100;
      res.push([Math.round(accDur), val, val, freeDur > accDur / 2 ? 1 : 0]);
      accDur = 0;
      maxP = 0;
      minP = 99;
      freeDur = 0;
    }
  }
  if (accDur > 0) {
    const val = Math.round(((maxP + minP) / 2) * 100) / 100;
    res.push([Math.round(accDur), val, val, freeDur > accDur / 2 ? 1 : 0]);
  }
  return res;
}

const seenIds = new Map();
const indexList = [];
const chunks = new Map();
let skippedOutliers = 0;

for (const w of raw) {
  // Filter out non-workout single-block ultra-long race-day placeholders (>8h single block)
  if (w.duration_seconds > 28800 && (!w.blocks || w.blocks.length <= 2)) {
    skippedOutliers++;
    continue;
  }

  // Deduplicate colliding IDs deterministically
  let id = String(w.id || '').trim() || `workout_${indexList.length}`;
  const count = seenIds.get(id) || 0;
  seenIds.set(id, count + 1);
  if (count > 0) {
    id = `${id}__${count + 1}`;
  }

  const chunk = getChunkName(w.category);
  if (!chunks.has(chunk)) chunks.set(chunk, {});

  const fullDesc = (w.description || '').trim();
  const shortDesc = fullDesc.length > 120 ? `${fullDesc.slice(0, 120)}…` : fullDesc;

  indexList.push({
    id,
    name: w.name,
    description: shortDesc,
    category: w.category || 'general',
    source: w.source || 'library',
    sportType: w.sportType || 'bike',
    tags: Array.isArray(w.tags) ? w.tags : [],
    intensity_tags: Array.isArray(w.intensity_tags) ? w.intensity_tags : [],
    author: w.author || '',
    duration_seconds: Number(w.duration_seconds) || 0,
    normalized_power_pct: Number((Number(w.normalized_power_pct) || 0).toFixed(3)),
    chunk,
    preview_bars: buildPreviewBars(w.blocks),
  });

  chunks.get(chunk)[id] = {
    description: fullDesc,
    blocks: w.blocks || [],
  };
}

const indexPath = path.join(outDir, 'workouts-index.json');
fs.writeFileSync(indexPath, JSON.stringify(indexList));

for (const [chunkName, data] of chunks.entries()) {
  fs.writeFileSync(path.join(chunksDir, `${chunkName}.json`), JSON.stringify(data));
}

const indexKb = (fs.statSync(indexPath).size / 1024).toFixed(1);
console.log(`[catalog] Built ${indexList.length} workouts (skipped ${skippedOutliers} outliers)`);
console.log(`[catalog] workouts-index.json: ${indexKb} KB`);
for (const [chunkName] of chunks.entries()) {
  const kb = (fs.statSync(path.join(chunksDir, `${chunkName}.json`)).size / 1024).toFixed(1);
  console.log(`[catalog] chunks/${chunkName}.json: ${kb} KB`);
}
