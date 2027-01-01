/**
 * Weekly Report Email Service (Zero external npm dependencies).
 * - Channel 1: Resend HTTP API (`RESEND_API_KEY`)
 * - Channel 2: Lightweight native `node:tls` SMTP client (`SMTP_HOST` + `SMTP_USER` + `SMTP_PASS`, default port 465)
 * - Swiss Editorial Light inline HTML template with HMAC-SHA256 one-click unsubscribe link.
 * - Strict privacy: NEVER prints or logs plaintext recipient email addresses.
 */
import crypto from 'node:crypto';
import tls from 'node:tls';
import type { DailyReviewPayload, WeeklyReviewPayload } from '../../src/types.ts';
import { getServerConfig } from '../config/env.ts';

export type EmailProviderType = 'resend' | 'smtp' | 'none';

export interface EmailProviderStatus {
  configured: boolean;
  provider: EmailProviderType;
  from: string;
}

export function getEmailProviderStatus(): EmailProviderStatus {
  const from = (process.env.WEEKLY_REPORT_FROM || 'CyclingHub <noreply@cycline.top>').trim();
  if (process.env.RESEND_API_KEY && process.env.RESEND_API_KEY.trim()) {
    return { configured: true, provider: 'resend', from };
  }
  if (
    process.env.SMTP_HOST &&
    process.env.SMTP_USER &&
    process.env.SMTP_PASS &&
    process.env.SMTP_HOST.trim() &&
    process.env.SMTP_USER.trim() &&
    process.env.SMTP_PASS.trim()
  ) {
    return { configured: true, provider: 'smtp', from };
  }
  return { configured: false, provider: 'none', from };
}

export function isPlaceholderOrInvalidEmail(email?: string | null): boolean {
  const clean = String(email || '').trim().toLowerCase();
  if (!clean || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(clean)) return true;
  if (
    clean.endsWith('.local') ||
    clean.endsWith('.invalid') ||
    clean.endsWith('.localhost') ||
    clean.endsWith('@local')
  ) {
    return true;
  }
  return false;
}

export function signUnsubscribeToken(uid: string): string {
  const secret = getServerConfig().tokenVaultSecret;
  return crypto
    .createHmac('sha256', secret)
    .update(`weekly_unsub:${uid}`)
    .digest('base64url')
    .slice(0, 32);
}

export function verifyUnsubscribeToken(uid: string, sig: string): boolean {
  if (!uid || !sig) return false;
  const expected = signUnsubscribeToken(uid);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function escapeHtml(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function extractBareEmail(fromHeader: string): string {
  const m = fromHeader.match(/<([^>]+)>/);
  return (m ? m[1] : fromHeader).trim();
}

function encodeMimeHeader(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, 'utf-8').toString('base64')}?=`;
}

function dotStuff(body: string): string {
  return body
    .replace(/\r?\n/g, '\r\n')
    .replace(/^\./gm, '..');
}

export function buildWeeklyReportEmailHtml(params: {
  nickname: string;
  report: WeeklyReviewPayload;
  unsubscribeUrl: string;
  appBaseUrl?: string;
}): { subject: string; html: string; text: string } {
  const { nickname, report, unsubscribeUrl } = params;
  const baseUrl = (params.appBaseUrl || process.env.PUBLIC_APP_URL || 'https://hub.cycline.top').replace(
    /\/+$/,
    ''
  );
  const ctaUrl = `${baseUrl}/calendar?tab=review&period=weekly&week=${encodeURIComponent(report.weekKey)}`;
  const rangeLabel = report.labelZh.replace(/^周报\s*·\s*/, '');
  const hours = (report.durationSec / 3600).toFixed(1);
  const completionText =
    report.totalPlannedCount > 0
      ? `${report.completedPlannedCount}/${report.totalPlannedCount}`
      : '—';
  const subject = `CyclingHub ${report.labelZh}：${report.ridesCount} 场骑行 · ${hours}h · ${report.totalTss} TSS`;

  const text = [
    `${nickname}，这是你的 CyclingHub ${report.labelZh}（${rangeLabel}）`,
    `骑行 ${report.ridesCount} 场 | 时长 ${hours}h | 负荷 ${report.totalTss} TSS | 课表达成 ${completionText}`,
    report.focusSummaryZh,
    report.nextWeekFocusZh,
    `查看完整周报与下周排课：${ctaUrl}`,
    `退订周报邮件：${unsubscribeUrl}`,
  ].join('\n\n');

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background:#F7F7F5;color:#18181B;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Helvetica Neue',Arial,sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#F7F7F5;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#FFFFFF;border-radius:20px;padding:32px 28px;border:1px solid #ECECE8;">
          <tr>
            <td style="padding-bottom:18px;border-bottom:1px solid #F2F2EE;">
              <span style="font-size:16px;font-weight:700;letter-spacing:-0.02em;color:#111214;">CyclingHub</span>
              <span style="float:right;font-size:12px;color:#A1A1AA;font-variant-numeric:tabular-nums;">${escapeHtml(rangeLabel)}</span>
            </td>
          </tr>
          <tr>
            <td style="padding-top:22px;">
              <div style="font-size:12px;color:#D94E1F;font-weight:600;margin-bottom:6px;">每周训练周报</div>
              <h1 style="margin:0;font-size:22px;font-weight:700;line-height:1.35;color:#18181B;">${escapeHtml(nickname)}，本周辛苦了</h1>
            </td>
          </tr>
          <tr>
            <td style="padding-top:22px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                <tr>
                  <td width="25%" style="padding:12px 10px;background:#F7F7F5;border-radius:12px;text-align:center;">
                    <div style="font-size:11px;color:#71717A;">骑行场次</div>
                    <div style="font-size:20px;font-weight:700;color:#18181B;font-variant-numeric:tabular-nums;margin-top:4px;">${report.ridesCount}</div>
                  </td>
                  <td width="6"></td>
                  <td width="25%" style="padding:12px 10px;background:#F7F7F5;border-radius:12px;text-align:center;">
                    <div style="font-size:11px;color:#71717A;">总时长</div>
                    <div style="font-size:20px;font-weight:700;color:#18181B;font-variant-numeric:tabular-nums;margin-top:4px;">${hours}h</div>
                  </td>
                  <td width="6"></td>
                  <td width="25%" style="padding:12px 10px;background:#F7F7F5;border-radius:12px;text-align:center;">
                    <div style="font-size:11px;color:#71717A;">总负荷</div>
                    <div style="font-size:20px;font-weight:700;color:#18181B;font-variant-numeric:tabular-nums;margin-top:4px;">${report.totalTss}</div>
                  </td>
                  <td width="6"></td>
                  <td width="25%" style="padding:12px 10px;background:#F7F7F5;border-radius:12px;text-align:center;">
                    <div style="font-size:11px;color:#71717A;">课表达成</div>
                    <div style="font-size:20px;font-weight:700;color:#18181B;font-variant-numeric:tabular-nums;margin-top:4px;">${escapeHtml(completionText)}</div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding-top:20px;">
              <div style="font-size:14px;line-height:1.65;color:#27272A;">${escapeHtml(report.focusSummaryZh)}</div>
              <div style="font-size:13px;line-height:1.65;color:#52525B;margin-top:10px;padding:12px 14px;background:#FAF9F6;border-radius:12px;">
                <strong style="color:#18181B;">下周建议：</strong>${escapeHtml(report.nextWeekFocusZh)}
              </div>
            </td>
          </tr>
          <tr>
            <td style="padding-top:24px;">
              <a href="${escapeHtml(ctaUrl)}" style="display:inline-block;background:#D94E1F;color:#FFFFFF;text-decoration:none;font-size:14px;font-weight:600;padding:12px 24px;border-radius:12px;">查看完整周报与下周排课 →</a>
            </td>
          </tr>
          <tr>
            <td style="padding-top:24px;margin-top:24px;border-top:1px solid #F2F2EE;font-size:11px;color:#A1A1AA;line-height:1.6;">
              不想再收到每周训练周报？<a href="${escapeHtml(unsubscribeUrl)}" style="color:#71717A;text-decoration:underline;">点击一键退订</a>，无需登录。
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  return { subject, html, text };
}

async function sendViaResend(params: {
  from: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  unsubscribeUrl: string;
  listId?: string;
}): Promise<void> {
  const apiKey = (process.env.RESEND_API_KEY || '').trim();
  const resp = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: params.from,
      to: [params.to],
      subject: params.subject,
      html: params.html,
      text: params.text,
      headers: {
        'List-Unsubscribe': `<${params.unsubscribeUrl}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        'List-Id': params.listId || 'CyclingHub Weekly Report <weekly.mail.cycline.top>',
      },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`Resend HTTP ${resp.status}: ${errText.slice(0, 160)}`);
  }
}

async function sendViaSmtpTls(params: {
  from: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  unsubscribeUrl: string;
  listId?: string;
}): Promise<void> {
  const host = String(process.env.SMTP_HOST || '').trim();
  const port = Number(process.env.SMTP_PORT || 465);
  const user = String(process.env.SMTP_USER || '').trim();
  const pass = String(process.env.SMTP_PASS || '').trim();
  const mailFrom = extractBareEmail(params.from);
  const boundary = `chub_${crypto.randomBytes(12).toString('hex')}`;

  const mimeMessage = [
    `From: ${params.from}`,
    `To: <${params.to}>`,
    `Subject: ${encodeMimeHeader(params.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `List-Unsubscribe: <${params.unsubscribeUrl}>`,
    `List-Unsubscribe-Post: List-Unsubscribe=One-Click`,
    `List-Id: ${params.listId || 'CyclingHub Weekly Report <weekly.mail.cycline.top>'}`,
    `MIME-Version: 1.0`,
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    ``,
    `--${boundary}`,
    `Content-Type: text/plain; charset=UTF-8`,
    `Content-Transfer-Encoding: base64`,
    ``,
    Buffer.from(params.text, 'utf-8').toString('base64').replace(/.{76}/g, '$&\r\n'),
    ``,
    `--${boundary}`,
    `Content-Type: text/html; charset=UTF-8`,
    `Content-Transfer-Encoding: base64`,
    ``,
    Buffer.from(params.html, 'utf-8').toString('base64').replace(/.{76}/g, '$&\r\n'),
    ``,
    `--${boundary}--`,
  ].join('\r\n');

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) reject(err);
      else resolve();
    };

    const socket = tls.connect({
      host,
      port,
      servername: host,
      rejectUnauthorized: true,
    });
    socket.setTimeout(15_000, () => finish(new Error('SMTP connection timeout')));

    let buffer = '';
    let acc = '';
    let queueWaiter: ((reply: { code: number; text: string }) => void) | null = null;

    const readResponse = () =>
      new Promise<{ code: number; text: string }>((res, rej) => {
        if (settled) return rej(new Error('SMTP socket closed'));
        queueWaiter = res;
      });

    const flushLines = () => {
      const lines = buffer.split(/\r?\n/);
      // Keep last incomplete line in buffer
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line) continue;
        acc += (acc ? '\n' : '') + line;
        // Final line of SMTP reply has space after 3-digit code (e.g. "250 OK")
        if (/^\d{3} /.test(line)) {
          const code = Number(line.slice(0, 3));
          const cb = queueWaiter;
          const text = acc;
          queueWaiter = null;
          acc = '';
          if (cb) cb({ code, text });
        }
      }
    };

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf-8');
      flushLines();
    });
    socket.on('error', (err) => finish(err));
    socket.on('end', () => {
      if (!settled) finish(new Error('SMTP unexpected EOF'));
    });

    const sendCmd = async (cmd: string, expectedCodes: number[]) => {
      const wait = readResponse();
      socket.write(`${cmd}\r\n`);
      const resp = await wait;
      if (!expectedCodes.includes(resp.code)) {
        throw new Error(`SMTP rejected command with ${resp.code}`);
      }
      return resp;
    };

    (async () => {
      const greet = await readResponse();
      if (greet.code !== 220) throw new Error(`SMTP bad greeting ${greet.code}`);
      await sendCmd(`EHLO cycline.top`, [250]);
      await sendCmd(`AUTH LOGIN`, [334]);
      await sendCmd(Buffer.from(user, 'utf-8').toString('base64'), [334]);
      await sendCmd(Buffer.from(pass, 'utf-8').toString('base64'), [235]);
      await sendCmd(`MAIL FROM:<${mailFrom}>`, [250]);
      await sendCmd(`RCPT TO:<${params.to}>`, [250, 251]);
      await sendCmd(`DATA`, [354]);
      const dataWait = readResponse();
      socket.write(`${dotStuff(mimeMessage)}\r\n.\r\n`);
      const dataResp = await dataWait;
      if (dataResp.code !== 250) throw new Error(`SMTP DATA rejected ${dataResp.code}`);
      socket.write('QUIT\r\n');
      finish();
    })().catch((err: any) => finish(err instanceof Error ? err : new Error(String(err))));
  });
}

export async function sendWeeklyReportEmail(params: {
  to: string;
  nickname: string;
  report: WeeklyReviewPayload;
  unsubscribeUrl: string;
  appBaseUrl?: string;
}): Promise<{ provider: 'resend' | 'smtp' }> {
  const status = getEmailProviderStatus();
  if (!status.configured || status.provider === 'none') {
    throw new Error('EMAIL_NOT_CONFIGURED');
  }
  const { subject, html, text } = buildWeeklyReportEmailHtml({
    nickname: params.nickname,
    report: params.report,
    unsubscribeUrl: params.unsubscribeUrl,
    appBaseUrl: params.appBaseUrl,
  });
  if (status.provider === 'resend') {
    await sendViaResend({
      from: status.from,
      to: params.to,
      subject,
      html,
      text,
      unsubscribeUrl: params.unsubscribeUrl,
    });
    return { provider: 'resend' };
  }
  await sendViaSmtpTls({
    from: status.from,
    to: params.to,
    subject,
    html,
    text,
    unsubscribeUrl: params.unsubscribeUrl,
  });
  return { provider: 'smtp' };
}

export function buildDailyReportEmailHtml(params: {
  nickname: string;
  report: DailyReviewPayload;
  unsubscribeUrl: string;
  appBaseUrl?: string;
}): { subject: string; html: string; text: string } {
  const { nickname, report, unsubscribeUrl } = params;
  const baseUrl = (params.appBaseUrl || process.env.PUBLIC_APP_URL || 'https://hub.cycline.top').replace(
    /\/+$/,
    ''
  );
  const ctaUrl = `${baseUrl}/calendar?tab=review&period=daily&date=${encodeURIComponent(report.date)}`;
  const ridesCount = report.rides.length;
  const totalSec = report.rides.reduce((s, r) => s + (r.movingSec || 0), 0);
  const totalTss = Math.round(report.rides.reduce((s, r) => s + (r.tss || 0), 0));
  const totalMin = Math.round(totalSec / 60);
  const durLabel = totalSec >= 3600 ? `${(totalSec / 3600).toFixed(1)}h` : `${totalMin}m`;
  const mainRide = [...report.rides].sort((a, b) => (b.tss || 0) - (a.tss || 0))[0] || null;
  const maxNp = report.rides.reduce((m, r) => Math.max(m, Math.round(r.npWatts || r.avgWatts || 0)), 0);
  const remKcal = Math.round(report.nutrition.targetKcal - report.nutrition.consumedKcal);

  const subject =
    ridesCount >= 2
      ? `CyclingHub ${report.date} 双练/多场日报：${ridesCount} 场 · ${durLabel} · ${totalTss} TSS`
      : `CyclingHub ${report.date} 骑后日报：${mainRide?.name || '今日训练'} · ${durLabel} · ${totalTss} TSS`;

  const winBadges = report.rides
    .flatMap((r) => (r.wins || []).map((w) => w.badgeZh))
    .filter((v, i, arr) => Boolean(v) && arr.indexOf(v) === i)
    .slice(0, 3);

  const coachExcerpt =
    ridesCount === 1
      ? mainRide?.aiReviewText || report.editorial?.coachCopyZh || report.headlineZh
      : report.dailySynthesisZh || report.editorial?.coachCopyZh || report.headlineZh;

  const winChipsHtml =
    winBadges.length > 0
      ? `<div style="margin-top:12px;">${winBadges
          .map(
            (b) =>
              `<span style="display:inline-block;margin:0 6px 6px 0;padding:3px 9px;border-radius:6px;background:#FCF2EE;color:#D94E1F;font-size:11px;font-weight:600;">★ ${escapeHtml(b)}</span>`
          )
          .join('')}</div>`
      : '';

  const reviewLinesHtml = String(coachExcerpt || '')
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 4)
    .map((line) => {
      const m = line.match(/^([^：:]{2,10})[：:]\s*(.+)$/);
      if (m) {
        return `<p style="margin:0 0 8px;font-size:13px;line-height:1.65;color:#27272A;"><strong style="color:#18181B;">${escapeHtml(m[1])}：</strong>${escapeHtml(m[2])}</p>`;
      }
      return `<p style="margin:0 0 8px;font-size:13px;line-height:1.65;color:#27272A;">${escapeHtml(line)}</p>`;
    })
    .join('');

  const multiRideRowsHtml =
    ridesCount >= 2
      ? `<tr>
          <td style="padding-top:16px;">
            <div style="font-size:12px;font-weight:600;color:#71717A;margin-bottom:8px;">分场执行摘要</div>
            ${report.rides
              .slice(0, 4)
              .map((r) => {
                const rDur = r.movingSec >= 3600 ? `${(r.movingSec / 3600).toFixed(1)}h` : `${Math.round(r.movingSec / 60)}m`;
                const rSummary = r.aiReviewSections?.verdict || r.aiReviewSummary || '';
                return `<div style="padding:10px 12px;margin-bottom:8px;background:#FAF9F6;border-radius:12px;">
                  <div style="font-size:13px;font-weight:600;color:#18181B;">${escapeHtml(r.name)} <span style="font-weight:400;font-size:11px;color:#71717A;font-variant-numeric:tabular-nums;">· ${rDur} · ${r.npWatts > 0 ? `${r.npWatts}W NP · ` : ''}${r.tss} TSS</span></div>
                  ${rSummary ? `<div style="margin-top:4px;font-size:12px;line-height:1.55;color:#52525B;">${escapeHtml(rSummary)}</div>` : ''}
                </div>`;
              })
              .join('')}
          </td>
        </tr>`
      : '';

  const text = [
    `${nickname}，这是你的 CyclingHub ${report.date} 训练日报`,
    `骑行 ${ridesCount} 场 | 时长 ${durLabel} | 最高 NP ${maxNp > 0 ? `${maxNp}W` : '—'} | 负荷 ${totalTss} TSS | 热量余量 ${remKcal} kcal`,
    report.headlineZh,
    winBadges.length > 0 ? `实测高光：${winBadges.join(' · ')}` : '',
    coachExcerpt,
    `查看完整日复盘与 1Hz 曲线：${ctaUrl}`,
    `退订骑后日报邮件：${unsubscribeUrl}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background:#F7F7F5;color:#18181B;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Helvetica Neue',Arial,sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#F7F7F5;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#FFFFFF;border-radius:20px;padding:32px 28px;border:1px solid #ECECE8;">
          <tr>
            <td style="padding-bottom:18px;border-bottom:1px solid #F2F2EE;">
              <span style="font-size:16px;font-weight:700;letter-spacing:-0.02em;color:#111214;">CyclingHub</span>
              <span style="float:right;font-size:12px;color:#A1A1AA;font-variant-numeric:tabular-nums;">${escapeHtml(report.date)}</span>
            </td>
          </tr>
          <tr>
            <td style="padding-top:22px;">
              <div style="font-size:12px;color:#D94E1F;font-weight:600;margin-bottom:6px;">${ridesCount >= 2 ? '今日多场训练日报' : '骑后训练日报'}</div>
              <h1 style="margin:0;font-size:20px;font-weight:700;line-height:1.38;color:#18181B;">${escapeHtml(report.headlineZh)}</h1>
              ${winChipsHtml}
            </td>
          </tr>
          <tr>
            <td style="padding-top:20px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                <tr>
                  <td width="25%" style="padding:12px 8px;background:#F7F7F5;border-radius:12px;text-align:center;">
                    <div style="font-size:11px;color:#71717A;">总时长</div>
                    <div style="font-size:18px;font-weight:700;color:#18181B;font-variant-numeric:tabular-nums;margin-top:4px;">${durLabel}</div>
                  </td>
                  <td width="6"></td>
                  <td width="25%" style="padding:12px 8px;background:#F7F7F5;border-radius:12px;text-align:center;">
                    <div style="font-size:11px;color:#71717A;">最高 NP</div>
                    <div style="font-size:18px;font-weight:700;color:#18181B;font-variant-numeric:tabular-nums;margin-top:4px;">${maxNp > 0 ? `${maxNp}W` : '—'}</div>
                  </td>
                  <td width="6"></td>
                  <td width="25%" style="padding:12px 8px;background:#F7F7F5;border-radius:12px;text-align:center;">
                    <div style="font-size:11px;color:#71717A;">总负荷</div>
                    <div style="font-size:18px;font-weight:700;color:#18181B;font-variant-numeric:tabular-nums;margin-top:4px;">${totalTss}</div>
                  </td>
                  <td width="6"></td>
                  <td width="25%" style="padding:12px 8px;background:#F7F7F5;border-radius:12px;text-align:center;">
                    <div style="font-size:11px;color:#71717A;">热量余量</div>
                    <div style="font-size:18px;font-weight:700;color:#18181B;font-variant-numeric:tabular-nums;margin-top:4px;">${remKcal}</div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding-top:18px;">
              <div style="padding:14px 16px;background:#FAF9F6;border-radius:14px;">
                <div style="font-size:11px;font-weight:600;color:#D94E1F;margin-bottom:8px;">私教复盘评语</div>
                ${reviewLinesHtml}
              </div>
            </td>
          </tr>
          ${multiRideRowsHtml}
          <tr>
            <td style="padding-top:24px;">
              <a href="${escapeHtml(ctaUrl)}" style="display:inline-block;background:#D94E1F;color:#FFFFFF;text-decoration:none;font-size:14px;font-weight:600;padding:12px 24px;border-radius:12px;">查看完整日报与功率曲线 →</a>
            </td>
          </tr>
          <tr>
            <td style="padding-top:24px;margin-top:24px;border-top:1px solid #F2F2EE;font-size:11px;color:#A1A1AA;line-height:1.6;">
              不想再收到骑后训练日报？<a href="${escapeHtml(unsubscribeUrl)}" style="color:#71717A;text-decoration:underline;">点击一键退订</a>，无需登录。
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  return { subject, html, text };
}

export async function sendDailyReportEmail(params: {
  to: string;
  nickname: string;
  report: DailyReviewPayload;
  unsubscribeUrl: string;
  appBaseUrl?: string;
}): Promise<{ provider: 'resend' | 'smtp' }> {
  const status = getEmailProviderStatus();
  if (!status.configured || status.provider === 'none') {
    throw new Error('EMAIL_NOT_CONFIGURED');
  }
  const { subject, html, text } = buildDailyReportEmailHtml({
    nickname: params.nickname,
    report: params.report,
    unsubscribeUrl: params.unsubscribeUrl,
    appBaseUrl: params.appBaseUrl,
  });
  const listId = 'CyclingHub Daily Report <daily.mail.cycline.top>';
  if (status.provider === 'resend') {
    await sendViaResend({
      from: status.from,
      to: params.to,
      subject,
      html,
      text,
      unsubscribeUrl: params.unsubscribeUrl,
      listId,
    });
    return { provider: 'resend' };
  }
  await sendViaSmtpTls({
    from: status.from,
    to: params.to,
    subject,
    html,
    text,
    unsubscribeUrl: params.unsubscribeUrl,
    listId,
  });
  return { provider: 'smtp' };
}

export function buildUnsubscribeHtmlPage(params: {
  ok: boolean;
  message: string;
  appUrl?: string;
  title?: string;
  headingOk?: string;
}): string {
  const appUrl = (params.appUrl || 'https://hub.cycline.top/calendar?tab=review').replace(/\/+$/, '');
  const title = params.title || 'CyclingHub 邮件退订';
  const headingOk = params.headingOk || '已退订每周训练周报';
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(title)}</title>
</head>
<body style="margin:0;padding:48px 16px;background:#F7F7F5;color:#18181B;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC',sans-serif;">
  <div style="max-width:440px;margin:0 auto;background:#FFFFFF;border-radius:20px;padding:32px 28px;border:1px solid #ECECE8;text-align:center;">
    <div style="font-size:15px;font-weight:700;color:#111214;margin-bottom:16px;">CyclingHub</div>
    <h1 style="margin:0 0 12px;font-size:20px;font-weight:700;color:${params.ok ? '#18181B' : '#B42318'};">${params.ok ? escapeHtml(headingOk) : '退订链接无效'}</h1>
    <p style="margin:0 0 24px;font-size:14px;line-height:1.6;color:#52525B;">${escapeHtml(params.message)}</p>
    <a href="${escapeHtml(appUrl)}" style="display:inline-block;background:#18181B;color:#FFFFFF;text-decoration:none;font-size:13px;font-weight:600;padding:10px 20px;border-radius:10px;">返回 CyclingHub</a>
  </div>
</body>
</html>`;
}
