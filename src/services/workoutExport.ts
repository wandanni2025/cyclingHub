import { Workout, expandBlocks } from '../types';

/**
 * Generate standard Zwift .zwo XML (always percentage of FTP) for manual import
 * into Zwift (Documents/Zwift/Workouts/<ZwiftID>/) or other indoor apps.
 */
export function buildZwoXml(workout: Workout): string {
  const escapeXml = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const lines: string[] = [];
  for (const block of expandBlocks(workout.blocks)) {
    if (block.duration <= 0) continue;
    if (block.type === 'FreeRide') {
      lines.push(`    <FreeRide Duration="${Math.round(block.duration)}" FlatRoad="1" />`);
      continue;
    }
    const powerLow = block.powerLow ?? block.power ?? 0.5;
    const powerHigh = block.powerHigh ?? block.power ?? powerLow;
    const isRamp = Math.abs(powerHigh - powerLow) > 0.005;
    const tag = isRamp ? (powerHigh > powerLow ? 'Warmup' : 'Cooldown') : 'SteadyState';
    const attrs: string[] = [`Duration="${Math.round(block.duration)}"`];
    if (isRamp) {
      attrs.push(`PowerLow="${powerLow.toFixed(4)}"`);
      attrs.push(`PowerHigh="${powerHigh.toFixed(4)}"`);
    } else {
      attrs.push(`Power="${powerLow.toFixed(4)}"`);
    }
    if (block.cadence && block.cadence > 0) {
      attrs.push(`Cadence="${Math.round(block.cadence)}"`);
    }
    lines.push(`    <${tag} ${attrs.join(' ')} />`);
  }

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workout_file>
  <author>${escapeXml(workout.author || 'CyclingHub')}</author>
  <name>${escapeXml(workout.name)}</name>
  <description>${escapeXml(workout.description || '')}</description>
  <sportType>bike</sportType>
  <workout>
${lines.join('\n')}
  </workout>
</workout_file>`;
}

// ── Garmin / COROS / 迈金 / iGPSPORT 兼容 FIT Workout 编码器 ─────

const FIT_CRC_TABLE = [
  0x0000, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401,
  0xa001, 0x6c00, 0x7800, 0xb401, 0x5000, 0x9c01, 0x8801, 0x4400,
];

function fitCrc16(bytes: Uint8Array): number {
  let crc = 0;
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i];
    let tmp = FIT_CRC_TABLE[crc & 0xf];
    crc = (crc >> 4) & 0x0fff;
    crc = crc ^ tmp ^ FIT_CRC_TABLE[byte & 0xf];
    tmp = FIT_CRC_TABLE[crc & 0xf];
    crc = (crc >> 4) & 0x0fff;
    crc = crc ^ tmp ^ FIT_CRC_TABLE[(byte >> 4) & 0xf];
  }
  return crc;
}

function writeFixedAscii(str: string, len: number): number[] {
  const out = new Array<number>(len).fill(0);
  const ascii = str.replace(/[^\x20-\x7e]/g, ' ').trim().slice(0, len - 1) || 'CyclingHub';
  for (let i = 0; i < ascii.length; i++) out[i] = ascii.charCodeAt(i);
  return out;
}

function pushU16(arr: number[], v: number) {
  arr.push(v & 0xff, (v >> 8) & 0xff);
}
function pushU32(arr: number[], v: number) {
  arr.push(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff);
}

/**
 * Build a minimal valid FIT Workout binary file (file_type=5, sport=2 cycling).
 * Uses %FTP power target (values 0..1000 represent %FTP directly in Garmin FIT spec;
 * 1000+W represents absolute watts). Putting it in Garmin/NewFiles or importing
 * into COROS/Magene/iGPSPORT works cleanly even for Garmin China (connect.garmin.cn).
 */
export function buildFitWorkoutBytes(workout: Workout, ftp: number): Uint8Array {
  const steps = expandBlocks(workout.blocks).filter((b) => b.duration > 0);
  const data: number[] = [];

  // 1) Definition + Data for file_id (global msg 0, local 0)
  // fields: type(0,enum,1), manufacturer(1,u16,2), product(2,u16,2), time_created(4,u32,4)
  data.push(0x40, 0x00, 0x00, 0x00, 0x00, 0x04);
  data.push(0, 1, 0x00, 1, 2, 0x84, 2, 2, 0x84, 4, 4, 0x86);
  const fitEpoch = Math.max(0, Math.floor(Date.now() / 1000) - 631065600);
  data.push(0x00, 5); // file_type = workout (5)
  pushU16(data, 1); // manufacturer = garmin (1)
  pushU16(data, 1); // product
  pushU32(data, fitEpoch);

  // 2) Definition + Data for workout (global msg 26, local 1)
  // fields: sport(4,enum,1), num_valid_steps(6,u16,2), wkt_name(8,string,24)
  data.push(0x41, 0x00, 0x00, 26, 0x00, 0x03);
  data.push(4, 1, 0x00, 6, 2, 0x84, 8, 24, 0x07);
  data.push(0x01, 2); // sport = cycling (2)
  pushU16(data, Math.min(steps.length, 250));
  data.push(...writeFixedAscii(workout.name, 24));

  // 3) Definition for workout_step (global msg 27, local 2)
  // fields:
  //   254 message_index(u16,2)
  //   1 duration_type(enum,1) -> 0=time
  //   2 duration_value(u32,4) -> milliseconds
  //   3 target_type(enum,1) -> 4=power, 2=open
  //   4 target_value(u32,4) -> 0=custom
  //   5 custom_target_value_low(u32,4) -> watts + 1000 (widely supported by all bike computers)
  //   6 custom_target_value_high(u32,4) -> watts + 1000
  //   7 intensity(enum,1) -> 0=active, 1=rest, 2=warmup, 3=cooldown
  data.push(0x42, 0x00, 0x00, 27, 0x00, 0x08);
  data.push(
    254, 2, 0x84,
    1, 1, 0x00,
    2, 4, 0x86,
    3, 1, 0x00,
    4, 4, 0x86,
    5, 4, 0x86,
    6, 4, 0x86,
    7, 1, 0x00
  );

  const safeFtp = Math.max(80, Math.min(600, ftp || 200));
  steps.slice(0, 250).forEach((step, idx) => {
    const isFree = step.type === 'FreeRide';
    const pLow = step.powerLow ?? step.power ?? 0.55;
    const pHigh = step.powerHigh ?? step.power ?? pLow;
    const minPct = Math.min(pLow, pHigh);
    const maxPct = Math.max(pLow, pHigh);
    // Add +/- 3% band for steady blocks so head units show a clean target zone
    const targetLowW = Math.max(20, Math.round((isFree ? 0 : Math.max(0.2, minPct - 0.03)) * safeFtp));
    const targetHighW = Math.max(targetLowW + 10, Math.round((isFree ? 0 : maxPct + 0.03) * safeFtp));

    let intensity = 0; // active
    if (step.type === 'Warmup') intensity = 2;
    else if (step.type === 'Cooldown') intensity = 3;
    else if (maxPct < 0.6) intensity = 1; // rest

    data.push(0x02);
    pushU16(data, idx);
    data.push(0); // duration_type = time
    pushU32(data, Math.round(step.duration * 1000));
    data.push(isFree ? 2 : 4); // target_type = open(2) | power(4)
    pushU32(data, 0); // custom range
    pushU32(data, isFree ? 0 : targetLowW + 1000);
    pushU32(data, isFree ? 0 : targetHighW + 1000);
    data.push(intensity);
  });

  // FIT 14-byte header
  const dataBytes = new Uint8Array(data);
  const header = new Uint8Array(14);
  header[0] = 14; // header size
  header[1] = 0x20; // protocol 2.0
  header[2] = 0x5c; // profile version LSB (21.40)
  header[3] = 0x08; // profile version MSB
  header[4] = dataBytes.length & 0xff;
  header[5] = (dataBytes.length >> 8) & 0xff;
  header[6] = (dataBytes.length >> 16) & 0xff;
  header[7] = (dataBytes.length >> 24) & 0xff;
  header[8] = 0x2e; // '.'
  header[9] = 0x46; // 'F'
  header[10] = 0x49; // 'I'
  header[11] = 0x54; // 'T'
  const headerCrc = fitCrc16(header.subarray(0, 12));
  header[12] = headerCrc & 0xff;
  header[13] = (headerCrc >> 8) & 0xff;

  const full = new Uint8Array(header.length + dataBytes.length + 2);
  full.set(header, 0);
  full.set(dataBytes, header.length);
  const totalCrc = fitCrc16(full.subarray(0, header.length + dataBytes.length));
  full[full.length - 2] = totalCrc & 0xff;
  full[full.length - 1] = (totalCrc >> 8) & 0xff;
  return full;
}

export function triggerDownload(content: BlobPart, filename: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadWorkoutZwo(workout: Workout) {
  const safeName = workout.name.replace(/[^\w\u4e00-\u9fa5-]+/g, '_');
  triggerDownload(buildZwoXml(workout), `${safeName}.zwo`, 'application/xml;charset=utf-8');
}

export function downloadWorkoutFit(workout: Workout, ftp: number) {
  const safeName = workout.name.replace(/[^\w\u4e00-\u9fa5-]+/g, '_');
  const bytes = buildFitWorkoutBytes(workout, ftp);
  triggerDownload(bytes.buffer as ArrayBuffer, `${safeName}.fit`, 'application/octet-stream');
}
