#!/usr/bin/env node
/**
 * CyclingHub One-Time Redeem Code Batch Generator & Exporter (mbd.pub 卡密库存).
 *
 * Security:
 * - Generates cryptographically random codes using unambiguous 32-char alphabet (no 0/O/1/I).
 * - Exports plain one-code-per-line .txt files outside the Git repository by default.
 * - NEVER prints all plaintext codes to stdout (only masked samples + output file paths).
 * - Remote import pipes JSON over SSH stdin so codes never appear in process argv or shell logs.
 *
 * Usage:
 *   node scripts/generate-redeem-codes.mjs --sku pro_month --count 50 --batch mbd_202612
 *   node scripts/generate-redeem-codes.mjs --spec pro_month:50,pro_quarter:30,pro_year:50,pro_race:30 --batch mbd_202612 --remote
 *   node scripts/generate-redeem-codes.mjs --all-initial --batch mbd_202612 --out-dir /path/outside/repo --remote
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

const SKU_SPECS = {
  pro_race: { prefix: 'CHR', days: 7, tier: 'pro_race', priceYuan: 9.9, label: '单次备赛包（7天）' },
  pro_month: { prefix: 'CHM', days: 30, tier: 'pro', priceYuan: 19.9, label: 'Pro 月卡（30天）' },
  pro_quarter: { prefix: 'CHQ', days: 90, tier: 'pro', priceYuan: 49.9, label: 'Pro 季卡（90天）' },
  pro_year: { prefix: 'CHY', days: 365, tier: 'pro', priceYuan: 99, label: 'Pro 年卡（365天）' },
};

const INITIAL_BATCH_SPEC = [
  { sku: 'pro_month', count: 50 },
  { sku: 'pro_quarter', count: 30 },
  { sku: 'pro_year', count: 50 },
  { sku: 'pro_race', count: 30 },
];

function chinaMonthStamp() {
  const iso = new Date(Date.now() + 8 * 3600_000).toISOString();
  return `${iso.slice(0, 4)}${iso.slice(5, 7)}`;
}

function parseArgs(argv) {
  const opts = {
    sku: '',
    count: 0,
    spec: '',
    allInitial: false,
    batch: `mbd_${chinaMonthStamp()}`,
    outDir: '',
    localDb: '',
    noLocalDb: false,
    remote: false,
    remoteHost: process.env.CVM_HOST || 'root@118.195.146.58',
    remoteKey: process.env.CVM_KEY || path.join(process.env.HOME || '', '.ssh', 'id_ed25519'),
    remoteDb: '/var/lib/cycling-hub/redeem-codes.json',
    dryRun: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--sku' && argv[i + 1]) opts.sku = argv[++i];
    else if (a === '--count' && argv[i + 1]) opts.count = Number(argv[++i]);
    else if (a === '--spec' && argv[i + 1]) opts.spec = argv[++i];
    else if (a === '--all-initial') opts.allInitial = true;
    else if (a === '--batch' && argv[i + 1]) opts.batch = argv[++i].trim();
    else if (a === '--out-dir' && argv[i + 1]) opts.outDir = argv[++i];
    else if (a === '--local-db' && argv[i + 1]) opts.localDb = argv[++i];
    else if (a === '--no-local-db') opts.noLocalDb = true;
    else if (a === '--remote') opts.remote = true;
    else if (a === '--remote-host' && argv[i + 1]) opts.remoteHost = argv[++i];
    else if (a === '--remote-key' && argv[i + 1]) opts.remoteKey = argv[++i];
    else if (a === '--remote-db' && argv[i + 1]) opts.remoteDb = argv[++i];
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--help' || a === '-h') {
      console.log(`Usage:
  node scripts/generate-redeem-codes.mjs --sku pro_month --count 50 [--batch mbd_202612] [--out-dir <dir>] [--remote]
  node scripts/generate-redeem-codes.mjs --spec pro_month:50,pro_quarter:30,pro_year:50,pro_race:30 [--batch mbd_202612] [--remote]
  node scripts/generate-redeem-codes.mjs --all-initial [--batch mbd_202612] [--out-dir <dir>] [--remote]`);
      process.exit(0);
    } else {
      throw new Error(`未知参数: ${a}`);
    }
  }
  return opts;
}

function randomChunk(len) {
  let s = '';
  for (let i = 0; i < len; i++) {
    s += ALPHABET[crypto.randomInt(0, ALPHABET.length)];
  }
  return s;
}

function generateRecords(items, batch, existingCodes) {
  const nowIso = new Date().toISOString();
  const seen = new Set(existingCodes);
  const bySku = new Map();
  const allRecords = [];

  for (const { sku, count } of items) {
    const spec = SKU_SPECS[sku];
    if (!spec) throw new Error(`不支持的 SKU: ${sku}（可选：${Object.keys(SKU_SPECS).join(', ')}）`);
    if (!Number.isInteger(count) || count < 1 || count > 5000) {
      throw new Error(`SKU ${sku} 的数量必须为 1–5000 的整数`);
    }
    const list = [];
    while (list.length < count) {
      const code = `${spec.prefix}-${randomChunk(4)}-${randomChunk(4)}`;
      if (seen.has(code)) continue;
      seen.add(code);
      const rec = {
        code,
        sku,
        days: spec.days,
        tier: spec.tier,
        priceYuan: spec.priceYuan,
        batch,
        createdAt: nowIso,
        usedByUserId: null,
        usedAt: null,
        revoked: false,
      };
      list.push(rec);
      allRecords.push(rec);
    }
    bySku.set(sku, list);
  }
  return { bySku, allRecords };
}

function loadExistingKeysLocal(filePath) {
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    if (parsed?.codes && typeof parsed.codes === 'object') return Object.keys(parsed.codes);
  } catch {
    // ignore
  }
  return [];
}

function mergeIntoLocalDb(filePath, records) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  let db = { version: 1, codes: {} };
  if (fs.existsSync(filePath)) {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    if (parsed?.codes && typeof parsed.codes === 'object') db = parsed;
  }
  let added = 0;
  let skipped = 0;
  for (const r of records) {
    if (db.codes[r.code]) {
      skipped++;
      continue;
    }
    db.codes[r.code] = r;
    added++;
  }
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, filePath);
  return { added, skipped, total: Object.keys(db.codes).length };
}

function fetchRemoteExistingKeys(opts) {
  const remoteScript = `
const fs = require('fs');
const target = ${JSON.stringify(opts.remoteDb)};
if (!fs.existsSync(target)) { process.stdout.write('[]'); process.exit(0); }
const d = JSON.parse(fs.readFileSync(target, 'utf8'));
process.stdout.write(JSON.stringify(Object.keys((d && d.codes) || {})));
`;
  const scriptB64 = Buffer.from(remoteScript, 'utf-8').toString('base64');
  const out = execFileSync(
    'ssh',
    ['-i', opts.remoteKey, opts.remoteHost, `node -e "eval(Buffer.from('${scriptB64}','base64').toString())"`],
    { encoding: 'utf-8' }
  );
  return JSON.parse(out.trim() || '[]');
}

function importRemoteDb(opts, records) {
  const remoteScript = `
const fs = require('fs');
const path = require('path');
const target = ${JSON.stringify(opts.remoteDb)};
const incoming = JSON.parse(fs.readFileSync(0, 'utf8'));
fs.mkdirSync(path.dirname(target), { recursive: true });
let db = { version: 1, codes: {} };
if (fs.existsSync(target)) {
  const parsed = JSON.parse(fs.readFileSync(target, 'utf8'));
  if (parsed && parsed.codes && typeof parsed.codes === 'object') db = parsed;
}
let added = 0, skipped = 0;
for (const r of incoming) {
  if (!r || !r.code || db.codes[r.code]) { skipped++; continue; }
  db.codes[r.code] = r;
  added++;
}
const tmp = target + '.' + process.pid + '.tmp';
fs.writeFileSync(tmp, JSON.stringify(db, null, 2), { mode: 0o600 });
fs.renameSync(tmp, target);
process.stdout.write(JSON.stringify({ added, skipped, total: Object.keys(db.codes).length }));
`;
  // Pass script + payload cleanly over ssh stdin using a delimiter-free base64 wrapper for script
  const scriptB64 = Buffer.from(remoteScript, 'utf-8').toString('base64');
  const out = execFileSync(
    'ssh',
    ['-i', opts.remoteKey, opts.remoteHost, `node -e "eval(Buffer.from('${scriptB64}','base64').toString())"`],
    {
      input: JSON.stringify(records),
      encoding: 'utf-8',
    }
  );
  return JSON.parse(out.trim());
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  let items = [];
  if (opts.allInitial) {
    items = INITIAL_BATCH_SPEC;
  } else if (opts.spec) {
    items = opts.spec
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((pair) => {
        const [sku, cnt] = pair.split(':');
        return { sku: sku.trim(), count: Number(cnt) };
      });
  } else if (opts.sku && opts.count > 0) {
    items = [{ sku: opts.sku, count: opts.count }];
  } else {
    throw new Error('请指定 --sku <sku> --count <N>，或 --spec ...，或 --all-initial');
  }

  const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const defaultOutDir = path.join(
    process.env.HOME || repoRoot,
    '.cyclinghub-redeem-exports',
    opts.batch
  );
  const outDir = path.resolve(opts.outDir || defaultOutDir);
  const localDbPath = path.resolve(
    opts.localDb || path.join(process.env.DATA_DIR || path.join(repoRoot, 'server', 'data'), 'redeem-codes.json')
  );

  // Guard against accidental placement inside git-tracked workspace folders
  if (outDir.startsWith(repoRoot) && !outDir.startsWith(path.join(repoRoot, 'server', 'data'))) {
    console.warn(`⚠️  注意：导出目录位于仓库内（${outDir}），请勿将生成的真实兑换码提交进 Git。`);
  }

  const existing = new Set();
  if (!opts.noLocalDb) {
    for (const k of loadExistingKeysLocal(localDbPath)) existing.add(k);
  }
  if (opts.remote && !opts.dryRun) {
    for (const k of fetchRemoteExistingKeys(opts)) existing.add(k);
  }

  const { bySku, allRecords } = generateRecords(items, opts.batch, existing);

  console.log(`Batch: ${opts.batch} | Total codes: ${allRecords.length}${opts.dryRun ? ' (DRY RUN)' : ''}`);
  if (opts.dryRun) {
    for (const [sku, list] of bySku.entries()) {
      const spec = SKU_SPECS[sku];
      console.log(`  - ${sku} (${spec.label}, ¥${spec.priceYuan}): ${list.length} 枚 [示例格式: ${spec.prefix}-XXXX-XXXX]`);
    }
    return;
  }

  fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const summaryLines = [
    `CyclingHub 面包多一次性兑换码导出清单（不含明文码）`,
    `批次: ${opts.batch}`,
    `生成时间: ${new Date().toISOString()}`,
    `使用说明: 打开对应 .txt 文件，全选复制（每行 1 个码，无表头无空行），直接粘贴到面包多「卡密/兑换码」商品库存。`,
    `安全提醒: 严禁提交进 Git 仓库或公开发布。`,
    ``,
  ];

  for (const [sku, list] of bySku.entries()) {
    const spec = SKU_SPECS[sku];
    const txtName = `${opts.batch}_${sku}_${list.length}.txt`;
    const txtPath = path.join(outDir, txtName);
    fs.writeFileSync(txtPath, list.map((r) => r.code).join('\n') + '\n', { mode: 0o600 });
    summaryLines.push(`- ${spec.label} | SKU=${sku} | ¥${spec.priceYuan} | ${spec.days}天 | 数量=${list.length} | 文件=${txtName}`);
    console.log(`  ✓ ${sku} (${spec.label}, ¥${spec.priceYuan}): ${list.length} 枚 -> ${txtPath} [格式 ${spec.prefix}-****-****]`);
  }

  const summaryPath = path.join(outDir, 'README_SUMMARY.txt');
  fs.writeFileSync(summaryPath, summaryLines.join('\n') + '\n', { mode: 0o600 });

  if (!opts.noLocalDb) {
    const localRes = mergeIntoLocalDb(localDbPath, allRecords);
    console.log(`  ✓ 本地码池已导入 (${localDbPath}): 新增 ${localRes.added} / 跳过 ${localRes.skipped} / 总计 ${localRes.total}`);
  }

  if (opts.remote) {
    const remoteRes = importRemoteDb(opts, allRecords);
    console.log(`  ✓ 线上码池已同步 (${opts.remoteHost}:${opts.remoteDb}): 新增 ${remoteRes.added} / 跳过 ${remoteRes.skipped} / 总计 ${remoteRes.total}`);
  }

  console.log(`汇总说明: ${summaryPath}`);
}

main();
