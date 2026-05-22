import { Workout, expandBlocks } from '../types';

const ICU_BASE = 'https://intervals.icu/api/v1';

function getApiKey(): string {
  // Only env var fallback (localStorage API key input removed in favor of OAuth)
  const key = (import.meta as any).env?.VITE_INTERVALS_ICU_API_KEY
    || (window as any).__INTERVALS_ICU_API_KEY
    || '';
  return key;
}

function getAccessToken(): string | null {
  return localStorage.getItem('intervals_icu_access_token');
}

/**
 * Build authorization headers.
 * Prefer OAuth access token (Bearer) over API key (Basic auth).
 */
function getAuthHeaders(): Record<string, string> {
  const accessToken = getAccessToken();
  if (accessToken) {
    return { Authorization: `Bearer ${accessToken}` };
  }
  const apiKey = getApiKey();
  if (apiKey) {
    return { Authorization: `Basic ${btoa(`API_KEY:${apiKey}`)}` };
  }
  return {};
}

async function getAthleteId(): Promise<string> {
  const headers = getAuthHeaders();
  if (!headers.Authorization) {
    throw new Error('未配置 Intervals.icu 认证。请点击"连接 Intervals.icu"按钮进行授权');
  }
  const resp = await fetch(`${ICU_BASE}/athlete/0`, { headers });
  if (!resp.ok) throw new Error(`获取 athlete ID 失败: ${resp.status}`);
  const data = await resp.json();
  return String(data.id);
}

/**
 * Format a Date as YYYY-MM-DD using local timezone (avoids UTC offset issues).
 */
function toLocalDateString(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Build a .zwo XML string from workout data.
 * This preserves full workout details including text instructions per block,
 * which the Intervals.icu API will parse and display in the workout viewer.
 *
 * ZWO format reference: https://github.com/h4l/zwo-format
 *
 * Block types mapping:
 *   - SteadyState: constant power
 *   - Warmup / Cooldown: ramp with increasing/decreasing power
 *   - Ramp: generic ramp (power increasing)
 *   - IntervalsT: repeated on/off intervals (not used here, expanded already)
 */
export function _workoutToZwo(workout: Workout): string {
  const escapeXml = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const blocks: string[] = [];

  for (const block of expandBlocks(workout.blocks)) {
    if (block.duration <= 0) continue;

    const powerLow = block.powerLow ?? block.power ?? 0;
    const powerHigh = block.powerHigh ?? block.power ?? 0;
    const isRamp = Math.abs(powerHigh - powerLow) > 0.005;
    const durationSecs = block.duration;

    // Determine block type for ZWO
    // powerLow/powerHigh are fractions of FTP (e.g. 0.88 = 88%)
    // ZWO uses PowerLow/PowerHigh as fractions of FTP too
    let tag: string;
    if (isRamp) {
      // Classify ramp direction for better ZWO semantics
      tag = powerHigh > powerLow ? 'Warmup' : 'Cooldown';
    } else {
      tag = 'SteadyState';
    }

    const attrs: string[] = [
      `Duration="${durationSecs}"`,
    ];

    if (isRamp) {
      attrs.push(`PowerLow="${powerLow.toFixed(4)}"`);
      attrs.push(`PowerHigh="${powerHigh.toFixed(4)}"`);
    } else {
      attrs.push(`Power="${powerLow.toFixed(4)}"`);
    }

    // Cadence
    if (block.cadence && block.cadence > 0) {
      if (block.cadenceLow && block.cadenceHigh && block.cadenceLow !== block.cadenceHigh) {
        attrs.push(`CadenceLow="${block.cadenceLow}"`);
        attrs.push(`CadenceHigh="${block.cadenceHigh}"`);
      } else {
        attrs.push(`Cadence="${block.cadence}"`);
      }
    }

    blocks.push(`    <${tag} ${attrs.join(' ')} />`);
  }

  const authorTag = workout.author ? `  <author>${escapeXml(workout.author)}</author>\n` : '';
  const categoryTag = workout.category ? `  <category>${escapeXml(workout.category)}</category>\n` : '';
  const descriptionTag = workout.description
    ? `  <description>${escapeXml(workout.description)}</description>\n`
    : '';

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workout_file>
  <name>${escapeXml(workout.name)}</name>
${authorTag}${categoryTag}${descriptionTag}  <sportType>${escapeXml(workout.sportType || 'bike')}</sportType>
  <workout>
${blocks.join('\n')}
  </workout>
</workout_file>`;
}

/**
 * Build Intervals.icu native workout description text.
 * This format is more reliable than ZWO for the bulk events API since
 * it avoids file format parsing issues (422 "Unrecognised file format").
 *
 * Format reference: https://zonepace.cc/intervals-workout-format
 *   - Steady state: "- 5m 88%"
 *   - Ramp: "- 10m ramp 50%-75%"
 *   - Cadence: "- 5m 88% 90rpm"
 */
export function _workoutToDescription(workout: Workout): string {
  const lines: string[] = [];

  for (const block of expandBlocks(workout.blocks)) {
    if (block.duration <= 0) continue;

    const powerLow = block.powerLow ?? block.power ?? 0;
    const powerHigh = block.powerHigh ?? block.power ?? 0;
    const isRamp = Math.abs(powerHigh - powerLow) > 0.005;

    // Convert duration to human-readable format (e.g. "5m", "1m30s")
    const totalSecs = block.duration;
    const h = Math.floor(totalSecs / 3600);
    const m = Math.floor((totalSecs % 3600) / 60);
    const s = totalSecs % 60;
    let durStr = '';
    if (h > 0) durStr += `${h}h`;
    if (m > 0) durStr += `${m}m`;
    if (s > 0 && h === 0) durStr += `${s}s`;
    if (!durStr) durStr = '0s';

    // Convert power fractions to integer percentages (0.88 → 88%)
    const pctLow = Math.round(powerLow * 100);
    const pctHigh = Math.round(powerHigh * 100);

    let line = '- ';

    // Add block type name as cue text
    const typeName = block.type || '';
    if (typeName) {
      line += `${typeName} `;
    }

    line += durStr;

    if (isRamp) {
      line += ` ramp ${pctLow}%-${pctHigh}%`;
    } else {
      line += ` ${pctLow}%`;
    }

    // Cadence
    if (block.cadence && block.cadence > 0) {
      if (block.cadenceLow && block.cadenceHigh && block.cadenceLow !== block.cadenceHigh) {
        line += ` ${block.cadenceLow}-${block.cadenceHigh}rpm`;
      } else {
        line += ` ${block.cadence}rpm`;
      }
    }

    lines.push(line);
  }

  return lines.join('\n');
}

/**
 * Build .erg file content from workout data.
 * ERG format uses absolute watts (not %FTP like ZWO).
 *
 * Format:
 *   [COURSE HEADER]
 *   VERSION = 2
 *   UNITS = ENGLISH
 *   DESCRIPTION = ...
 *   FILE NAME = ...
 *   MINUTES WATTS
 *   [END COURSE HEADER]
 *   [COURSE DATA]
 *   minutes watts
 *   ...
 *   [END COURSE DATA]
 *
 * Power values (powerLow/powerHigh) are fractions of FTP.
 * We convert to watts using the provided FTP value.
 * For ramp blocks, we interpolate linearly between powerLow and powerHigh.
 */
function buildErgContent(workout: Workout, ftp: number): string {
  const lines: string[] = [];
  const safeName = workout.name.replace(/[^a-zA-Z0-9_-]/g, '_');

  // Header
  lines.push('[COURSE HEADER]');
  lines.push('VERSION = 2');
  lines.push('UNITS = ENGLISH');
  lines.push(`DESCRIPTION = ${workout.description || workout.name}`);
  lines.push(`FILE NAME = ${safeName}`);
  lines.push('MINUTES WATTS');
  lines.push('[END COURSE HEADER]');

  // Course data — each line: <minutes> <watts>
  lines.push('[COURSE DATA]');

  let cumulativeMinutes = 0;

  for (const block of expandBlocks(workout.blocks)) {
    if (block.duration <= 0) continue;

    const powerLow = block.powerLow ?? block.power ?? 0;
    const powerHigh = block.powerHigh ?? block.power ?? 0;
    const isRamp = Math.abs(powerHigh - powerLow) > 0.005;
    const durationSecs = block.duration;
    const endMinutes = cumulativeMinutes + durationSecs / 60;

    if (isRamp) {
      // For ramps, output start and end points; the ERG player interpolates
      const startWatts = Math.round(powerLow * ftp);
      const endWatts = Math.round(powerHigh * ftp);
      lines.push(`${cumulativeMinutes.toFixed(2)} ${startWatts}`);
      lines.push(`${endMinutes.toFixed(2)} ${endWatts}`);
    } else {
      // Steady state — single line is sufficient but we add end point for clarity
      const watts = Math.round(powerLow * ftp);
      lines.push(`${cumulativeMinutes.toFixed(2)} ${watts}`);
      lines.push(`${endMinutes.toFixed(2)} ${watts}`);
    }

    cumulativeMinutes = endMinutes;
  }

  lines.push('[END COURSE DATA]');

  return lines.join('\n');
}

export async function syncToIntervals(workout: Workout, ftp: number = 200, date?: string): Promise<any> {
  const authHeaders = getAuthHeaders();
  if (!authHeaders.Authorization) {
    throw new Error('未配置 Intervals.icu 认证。请点击"连接 Intervals.icu"按钮进行授权');
  }

  // 1. Get athlete ID
  const athleteId = await getAthleteId();

  // 2. Use provided date or default to today (local timezone)
  const dateStr = date || toLocalDateString(new Date());

  // 3. Build .erg file content and upload via base64 encoding
  //    .erg format uses absolute watts which is more reliably parsed
  //    by Intervals.icu than .zwo (avoids 422 "Unrecognised file format")
  const ergContent = buildErgContent(workout, ftp);
  const ergBase64 = btoa(unescape(encodeURIComponent(ergContent)));

  const event: Record<string, any> = {
    category: 'WORKOUT',
    start_date_local: `${dateStr}T00:00:00`,
    type: 'Ride',
    name: workout.name,
    filename: `${workout.name.replace(/[^a-zA-Z0-9_-]/g, '_')}.erg`,
    file_contents_base64: ergBase64,
  };

  const events = [event];

  const resp = await fetch(`${ICU_BASE}/athlete/${athleteId}/events/bulk?upsert=true`, {
    method: 'POST',
    headers: {
      ...authHeaders,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(events),
  });

  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`同步失败 (${resp.status}): ${text}`);
  }

  const results = await resp.json();
  // Bulk endpoint returns an array; return the first (and only) created event
  return Array.isArray(results) ? results[0] : results;
}