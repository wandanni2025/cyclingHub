#!/usr/bin/env node
/**
 * CyclingHub Product Analytics Report CLI
 * Zero-dependency reader for `$DATA_DIR/events.jsonl` (default: `server/data/events.jsonl`).
 *
 * Usage:
 *   node scripts/analytics-report.mjs
 *   node scripts/analytics-report.mjs --days 7
 *   node scripts/analytics-report.mjs /var/lib/cycling-hub/events.jsonl --days 30
 *   node scripts/analytics-report.mjs --all --json
 */
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
let fileArg = '';
let days = 14;
let asJson = false;

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--json') asJson = true;
  else if (a === '--all') days = 0;
  else if (a === '--days' && args[i + 1]) {
    days = Math.max(1, Number(args[++i]) || 14);
  } else if (!a.startsWith('-')) {
    fileArg = a;
  }
}

const defaultDir = process.env.DATA_DIR || path.resolve(process.cwd(), 'server', 'data');
const filePath = fileArg || process.env.EVENTS_FILE || path.join(defaultDir, 'events.jsonl');

if (!fs.existsSync(filePath)) {
  console.log(`未找到埋点日志文件：${filePath}`);
  console.log('提示：启动服务并产生访问/上报事件后会自动生成 events.jsonl。');
  process.exit(0);
}

const cutoffDate =
  days > 0
    ? new Date(Date.now() + 8 * 3600_000 - (days - 1) * 86_400_000).toISOString().slice(0, 10)
    : '';
const cutoffYm = cutoffDate ? cutoffDate.slice(0, 7) : '';
const todayDate = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);

const candidateFiles = [];
const archiveDir = path.join(path.dirname(filePath), 'archive');
if (fs.existsSync(archiveDir)) {
  try {
    const archNames = fs
      .readdirSync(archiveDir)
      .filter((n) => /^events-\d{4}-\d{2}\.jsonl$/.test(n))
      .sort();
    for (const name of archNames) {
      const ym = name.slice('events-'.length, 'events-YYYY-MM'.length);
      if (!cutoffYm || ym >= cutoffYm) {
        candidateFiles.push(path.join(archiveDir, name));
      }
    }
  } catch {
    // ignore archive read errors
  }
}
candidateFiles.push(filePath);

const events = [];
let parseErrors = 0;

for (const fp of candidateFiles) {
  const rawLines = fs.readFileSync(fp, 'utf-8').split(/\r?\n/);
  for (const line of rawLines) {
    if (!line.trim()) continue;
    try {
      const ev = JSON.parse(line);
      if (!ev?.event || !ev?.date) continue;
      if (cutoffDate && ev.date < cutoffDate) continue;
      events.push(ev);
    } catch {
      parseErrors++;
    }
  }
}

if (events.length === 0) {
  console.log(`文件 ${filePath} 在筛选范围（${days > 0 ? `近 ${days} 天` : '全部'}）内暂无事件。`);
  process.exit(0);
}

const actorKey = (e) => (e.userId ? `u:${e.userId}` : e.anonId ? `a:${e.anonId}` : '');
const uniqueAnons = new Set();
const uniqueUsers = new Set();
const todayAnons = new Set();
const todayUsers = new Set();
const dailyMap = new Map();
const eventCounts = new Map();
const deviceCounts = { mobile: 0, desktop: 0, unknown: 0 };
const deviceActors = { mobile: new Set(), desktop: new Set() };
const authTriggers = new Map();
const proTriggers = new Map();
const proDefaultSkus = new Map();
const errorCounts = new Map();
const pageDurations = new Map();
const stravaStubEvents = [];
const coachChipClicks = new Map();
const coachChatStats = {
  chipClicks: 0,
  chipActors: new Set(),
  sends: 0,
  sendActors: new Set(),
  mealAutoLogs: 0,
  mealAutoLogActors: new Set(),
  mealUndos: 0,
  strengthAutoLogs: 0,
  strengthAutoLogActors: new Set(),
  microAutoLogs: 0,
  microAutoLogActors: new Set(),
  proLocks: 0,
  proLockActors: new Set(),
  proDialogFromLock: 0,
};
const retentionFeatureStats = {
  feelCheckins: 0,
  feelActors: new Set(),
  feelBreakdown: { fresh: 0, normal: 0, heavy: 0 },
  microToggles: 0,
  microActors: new Set(),
  microCopyYesterday: 0,
  fatLossSettingChanges: 0,
  strengthCalendarAdds: 0,
  strengthCalendarActors: new Set(),
  impressionAdds: 0,
  impressionActors: new Set(),
  nutrPrefAdds: 0,
  nutrPrefActors: new Set(),
  aiNutrAdviceCalls: 0,
  aiNutrAdviceActors: new Set(),
  aiNutrMemoryCaptures: 0,
  stravaWritebacks: 0,
  stravaWritebackActors: new Set(),
  stravaWritebackFromModal: 0,
  pwaLaunches: 0,
  pwaActors: new Set(),
  onboardingTakeovers: 0,
  onboardingByFocus: { boost_ftp: 0, watts_safe_fat_loss: 0, race_prep: 0, dismiss: 0 },
  postRideHookImpressions: 0,
  postRideHookActors: new Set(),
  postRideHookBuckets: { today: 0, yesterday: 0, older_2d_plus: 0 },
};
const userActiveDates = new Map(); // userId -> Set<YYYY-MM-DD>

for (const e of events) {
  const isClient = e.source === 'client';
  if (e.anonId) uniqueAnons.add(e.anonId);
  if (e.userId) {
    uniqueUsers.add(e.userId);
    let uDates = userActiveDates.get(e.userId);
    if (!uDates) {
      uDates = new Set();
      userActiveDates.set(e.userId, uDates);
    }
    uDates.add(e.date);
  }
  if (e.event === 'page_view' && (e.props?.source === 'pwa' || String(e.path || '').includes('source=pwa'))) {
    retentionFeatureStats.pwaLaunches++;
    const ak = actorKey(e);
    if (ak) retentionFeatureStats.pwaActors.add(ak);
  }
  if (e.date === todayDate) {
    if (e.anonId) todayAnons.add(e.anonId);
    if (e.userId) todayUsers.add(e.userId);
  }

  let dayStat = dailyMap.get(e.date);
  if (!dayStat) {
    dayStat = { events: 0, pv: 0, anons: new Set(), users: new Set() };
    dailyMap.set(e.date, dayStat);
  }
  dayStat.events++;
  if (e.event === 'page_view') dayStat.pv++;
  if (e.anonId) dayStat.anons.add(e.anonId);
  if (e.userId) dayStat.users.add(e.userId);

  const countKey = `${e.source}:${e.event}`;
  eventCounts.set(countKey, (eventCounts.get(countKey) || 0) + 1);

  if (isClient) {
    const dev = e.device === 'mobile' || e.device === 'desktop' ? e.device : 'unknown';
    deviceCounts[dev]++;
    const ak = actorKey(e);
    if (ak && (dev === 'mobile' || dev === 'desktop')) deviceActors[dev].add(ak);
  }

  if (e.event === 'auth_modal_open') {
    const trig = String(e.props?.trigger || 'unknown');
    authTriggers.set(trig, (authTriggers.get(trig) || 0) + 1);
  }
  if (e.event === 'pro_dialog_open') {
    const trig = String(e.props?.trigger || 'unknown');
    proTriggers.set(trig, (proTriggers.get(trig) || 0) + 1);
    if (trig === 'dashboard_coach_chat_lock') coachChatStats.proDialogFromLock++;
    if (e.props?.defaultSku) {
      const ds = String(e.props.defaultSku);
      proDefaultSkus.set(ds, (proDefaultSkus.get(ds) || 0) + 1);
    }
  }

  if (e.event === 'coach_chat_chip_click') {
    coachChatStats.chipClicks++;
    const ak = actorKey(e);
    if (ak) coachChatStats.chipActors.add(ak);
    const cid = String(e.props?.chipId || 'unknown');
    coachChipClicks.set(cid, (coachChipClicks.get(cid) || 0) + 1);
  }
  if (e.event === 'coach_chat_send') {
    coachChatStats.sends++;
    const ak = actorKey(e);
    if (ak) coachChatStats.sendActors.add(ak);
  }
  if (e.event === 'coach_chat_nutrition_autolog') {
    if (e.props?.action === 'undo') {
      coachChatStats.mealUndos++;
    } else {
      coachChatStats.mealAutoLogs++;
      const ak = actorKey(e);
      if (ak) coachChatStats.mealAutoLogActors.add(ak);
    }
  }
  if (e.event === 'coach_chat_strength_autolog' && e.props?.action !== 'undo') {
    coachChatStats.strengthAutoLogs++;
    const ak = actorKey(e);
    if (ak) coachChatStats.strengthAutoLogActors.add(ak);
  }
  if (e.event === 'coach_chat_micronutrient_autolog' && e.props?.action !== 'undo') {
    coachChatStats.microAutoLogs++;
    const ak = actorKey(e);
    if (ak) coachChatStats.microAutoLogActors.add(ak);
  }
  if (e.event === 'activity_feel_checkin' || e.event === 'server_activity_feel_checkin') {
    if (e.event === 'server_activity_feel_checkin') {
      retentionFeatureStats.feelCheckins++;
      const sf = String(e.props?.subjectiveFeel || '');
      if (sf === 'fresh' || sf === 'normal' || sf === 'heavy') {
        retentionFeatureStats.feelBreakdown[sf]++;
      }
    }
    const ak = actorKey(e);
    if (ak) retentionFeatureStats.feelActors.add(ak);
  }
  if (e.event === 'nutrition_micronutrient_toggle') {
    retentionFeatureStats.microToggles++;
    const ak = actorKey(e);
    if (ak) retentionFeatureStats.microActors.add(ak);
  }
  if (e.event === 'nutrition_micronutrient_copy_yesterday') {
    retentionFeatureStats.microCopyYesterday++;
    const ak = actorKey(e);
    if (ak) retentionFeatureStats.microActors.add(ak);
  }
  if (e.event === 'nutrition_fatloss_setting_change') {
    retentionFeatureStats.fatLossSettingChanges++;
  }
  if (e.event === 'server_calendar_strength_add') {
    retentionFeatureStats.strengthCalendarAdds++;
    const ak = actorKey(e);
    if (ak) retentionFeatureStats.strengthCalendarActors.add(ak);
  }
  if (e.event === 'coach_impression_add') {
    retentionFeatureStats.impressionAdds++;
    const ak = actorKey(e);
    if (ak) retentionFeatureStats.impressionActors.add(ak);
  }
  if (e.event === 'nutrition_preference_add') {
    retentionFeatureStats.nutrPrefAdds++;
    const ak = actorKey(e);
    if (ak) retentionFeatureStats.nutrPrefActors.add(ak);
  }
  if (e.event === 'server_ai_nutrition_advice') {
    retentionFeatureStats.aiNutrAdviceCalls++;
    const ak = actorKey(e);
    if (ak) retentionFeatureStats.aiNutrAdviceActors.add(ak);
    if (Number(e.props?.memorySavedCount || 0) > 0) {
      retentionFeatureStats.aiNutrMemoryCaptures++;
    }
  }
  if (e.event === 'server_coach_onboarding_takeover') {
    retentionFeatureStats.onboardingTakeovers++;
    const fc = String(e.props?.focus || '');
    if (fc in retentionFeatureStats.onboardingByFocus) {
      retentionFeatureStats.onboardingByFocus[fc]++;
    }
  }
  if (e.event === 'post_ride_hook_impression') {
    retentionFeatureStats.postRideHookImpressions++;
    const ak = actorKey(e);
    if (ak) retentionFeatureStats.postRideHookActors.add(ak);
    const dSince = Number(e.props?.daysSinceRide);
    if (Number.isFinite(dSince)) {
      if (dSince <= 0) retentionFeatureStats.postRideHookBuckets.today++;
      else if (dSince === 1) retentionFeatureStats.postRideHookBuckets.yesterday++;
      else retentionFeatureStats.postRideHookBuckets.older_2d_plus++;
    }
  }
  if (e.event === 'strava_writeback_execute' || e.event === 'server_strava_writeback_execute') {
    if (e.event === 'server_strava_writeback_execute') {
      retentionFeatureStats.stravaWritebacks++;
    }
    if (e.event === 'strava_writeback_execute' && e.props?.surface === 'activity_modal') {
      retentionFeatureStats.stravaWritebackFromModal++;
    }
    const ak = actorKey(e);
    if (ak) retentionFeatureStats.stravaWritebackActors.add(ak);
  }
  if (e.event === 'coach_chat_pro_lock' || e.event === 'server_coach_chat_pro_lock') {
    coachChatStats.proLocks++;
    const ak = actorKey(e);
    if (ak) coachChatStats.proLockActors.add(ak);
  }

  if (
    e.event === 'sync_zero_rides_strava_stubs' ||
    e.event === 'server_sync_zero_rides_strava_stubs'
  ) {
    stravaStubEvents.push(e);
  }

  if (e.event === 'page_leave' && typeof e.durationMs === 'number' && e.durationMs >= 500) {
    const route = String(e.props?.route || e.path || 'unknown');
    let arr = pageDurations.get(route);
    if (!arr) {
      arr = [];
      pageDurations.set(route, arr);
    }
    arr.push(Math.min(e.durationMs, 30 * 60_000));
  }

  if (
    /error|_fail$/.test(e.event) ||
    e.event === 'server_unhandled_rejection' ||
    (e.props && e.props.ok === false)
  ) {
    const cat = String(e.props?.errorCategory || e.props?.reason || '');
    const key = cat ? `${e.event} (${cat})` : e.event;
    errorCounts.set(key, (errorCounts.get(key) || 0) + 1);
  }
}

// Funnel (by unique actor: userId preferred else anonId)
const actorsMatching = (pred) => {
  const s = new Set();
  for (const e of events) {
    if (!pred(e)) continue;
    const ak = actorKey(e);
    if (ak) s.add(ak);
  }
  return s.size;
};

const funnelSteps = [
  { label: '访问站点 (page_view)', count: actorsMatching((e) => e.event === 'page_view') },
  { label: '打开登录弹窗 (auth_modal_open)', count: actorsMatching((e) => e.event === 'auth_modal_open') },
  {
    label: '点击登录/授权按钮',
    count: actorsMatching((e) =>
      ['auth_click_icu', 'auth_click_strava', 'auth_click_icu_key', 'auth_email_submit'].includes(e.event)
    ),
  },
  {
    label: '登录/注册成功',
    count: actorsMatching((e) =>
      [
        'oauth_callback_success',
        'server_oauth_icu_success',
        'server_oauth_strava_success',
        'server_auth_login_success',
        'server_auth_register_success',
        'server_auth_icu_key_success',
      ].includes(e.event)
    ),
  },
  {
    label: '完成数据同步 / 上传 .FIT',
    count: actorsMatching(
      (e) =>
        ['server_sync_icu_complete', 'server_sync_strava_complete', 'server_fit_upload_success', 'fit_upload_success'].includes(e.event) ||
        (e.event === 'sync_complete' && e.props?.ok === true)
    ),
  },
  {
    label: '访问能力雷达 (/radar)',
    count: actorsMatching(
      (e) => e.event === 'page_view' && (e.props?.route === 'radar' || String(e.path || '').startsWith('/radar'))
    ),
  },
  {
    label: '成就卡导出 (复制/下载/长按)',
    count: actorsMatching((e) =>
      ['poster_copy_click', 'poster_download_click', 'poster_longpress_save'].includes(e.event)
    ),
  },
  {
    label: '打卡营养 / 微量元素 / 体感 / 力量',
    count: actorsMatching((e) =>
      [
        'nutrition_meal_log',
        'nutrition_goal_change',
        'nutrition_micronutrient_toggle',
        'nutrition_fatloss_setting_change',
        'server_nutrition_meal_log',
        'coach_chat_nutrition_autolog',
        'dashboard_nutrition_card_click',
        'activity_feel_checkin',
        'server_activity_feel_checkin',
        'server_calendar_strength_add',
        'coach_chat_strength_autolog',
      ].includes(e.event)
    ),
  },
  {
    label: '深度使用 AI 私教 / AI 灵活营养师',
    count: actorsMatching((e) =>
      ['coach_chat_chip_click', 'coach_chat_send', 'server_ai_nutrition_advice', 'nutrition_ai_advice'].includes(e.event)
    ),
  },
  { label: '打开 Pro 弹窗 (pro_dialog_open)', count: actorsMatching((e) => e.event === 'pro_dialog_open') },
  {
    label: '点击购卡 / 复制微信购买链接 / 提交兑换',
    count: actorsMatching((e) =>
      ['pro_pay_click', 'pro_mbd_buy_click', 'pro_mbd_link_copy', 'pro_mbd_qr_save', 'pro_earlybird_contact_copy', 'pro_redeem_submit'].includes(e.event)
    ),
  },
  {
    label: '付费订单 / 兑换成功',
    count: actorsMatching(
      (e) =>
        e.event === 'server_pro_redeem_success' ||
        e.event === 'pro_redeem_success' ||
        (e.event === 'server_pro_order' && e.props?.status === 'paid')
    ),
  },
];

const totalDeviceActors = deviceActors.mobile.size + deviceActors.desktop.size;
const mobilePct =
  totalDeviceActors > 0 ? Math.round((deviceActors.mobile.size / totalDeviceActors) * 1000) / 10 : 0;
const clientEventsTotal = events.filter((e) => e.source === 'client').length;
const serverEventsTotal = events.length - clientEventsTotal;
const totalErrors = Array.from(errorCounts.values()).reduce((s, n) => s + n, 0);
const errorRatePct = events.length > 0 ? Math.round((totalErrors / events.length) * 1000) / 10 : 0;

// Retention & L7 Stickiness (logged-in users)
const addDaysStr = (ymd, delta) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y || 2026, (m || 1) - 1, (d || 1) + delta)).toISOString().slice(0, 10);
};
const last7Cutoff = addDaysStr(todayDate, -6);
let wau7Count = 0;
let l7TotalDays = 0;
const l7Buckets = { d1: 0, d2_3: 0, d4_plus: 0 };
let d1Eligible = 0;
let d1Retained = 0;
let d3Eligible = 0;
let d3Retained = 0;
let d7Eligible = 0;
let d7Retained = 0;
for (const datesSet of userActiveDates.values()) {
  const sortedDates = Array.from(datesSet).sort();
  if (sortedDates.length === 0) continue;
  const first = sortedDates[0];
  const recent7 = sortedDates.filter((d) => d >= last7Cutoff && d <= todayDate).length;
  if (recent7 > 0) {
    wau7Count++;
    l7TotalDays += recent7;
    if (recent7 === 1) l7Buckets.d1++;
    else if (recent7 <= 3) l7Buckets.d2_3++;
    else l7Buckets.d4_plus++;
  }
  const d1 = addDaysStr(first, 1);
  if (d1 <= todayDate) {
    d1Eligible++;
    if (datesSet.has(d1)) d1Retained++;
  }
  const d3 = addDaysStr(first, 3);
  if (d3 <= todayDate) {
    d3Eligible++;
    if (sortedDates.some((d) => d > first && d <= d3)) d3Retained++;
  }
  const d7 = addDaysStr(first, 7);
  if (d7 <= todayDate) {
    d7Eligible++;
    if (sortedDates.some((d) => d >= addDaysStr(first, 5) && d <= d7)) d7Retained++;
  }
}
const retentionSummary = {
  wau7: wau7Count,
  dauOverWauPct: wau7Count > 0 ? Math.round((todayUsers.size / wau7Count) * 1000) / 10 : 0,
  avgActiveDaysL7: wau7Count > 0 ? Math.round((l7TotalDays / wau7Count) * 100) / 100 : 0,
  l7Buckets,
  d1Eligible,
  d1Retained,
  d3Eligible,
  d3Retained,
  d7Eligible,
  d7Retained,
};

const summary = {
  filePath,
  range: days > 0 ? `${cutoffDate} ~ ${todayDate} (近 ${days} 天)` : '全量历史',
  totalEvents: events.length,
  clientEvents: clientEventsTotal,
  serverEvents: serverEventsTotal,
  parseErrors,
  uniqueVisitorsAnon: uniqueAnons.size,
  uniqueLoggedInUsers: uniqueUsers.size,
  todayUV: todayAnons.size,
  todayDAU: todayUsers.size,
  mobileActorPct: mobilePct,
  mobileActors: deviceActors.mobile.size,
  desktopActors: deviceActors.desktop.size,
  totalErrors,
  errorRatePct,
  stravaStubHits: stravaStubEvents.length,
  stravaStubUsers: new Set(stravaStubEvents.map(actorKey).filter(Boolean)).size,
  funnel: funnelSteps,
  topEvents: Array.from(eventCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 25)
    .map(([key, count]) => ({ event: key, count })),
  authTriggers: Array.from(authTriggers.entries()).sort((a, b) => b[1] - a[1]),
  proTriggers: Array.from(proTriggers.entries()).sort((a, b) => b[1] - a[1]),
  proDefaultSkus: Array.from(proDefaultSkus.entries()).sort((a, b) => b[1] - a[1]),
  errors: Array.from(errorCounts.entries()).sort((a, b) => b[1] - a[1]),
  coachChat: {
    chipClicks: coachChatStats.chipClicks,
    chipActors: coachChatStats.chipActors.size,
    chipBreakdown: Array.from(coachChipClicks.entries()).sort((a, b) => b[1] - a[1]),
    sends: coachChatStats.sends,
    sendActors: coachChatStats.sendActors.size,
    mealAutoLogs: coachChatStats.mealAutoLogs,
    mealAutoLogActors: coachChatStats.mealAutoLogActors.size,
    mealUndos: coachChatStats.mealUndos,
    strengthAutoLogs: coachChatStats.strengthAutoLogs,
    strengthAutoLogActors: coachChatStats.strengthAutoLogActors.size,
    microAutoLogs: coachChatStats.microAutoLogs,
    microAutoLogActors: coachChatStats.microAutoLogActors.size,
    proLocks: coachChatStats.proLocks,
    proLockActors: coachChatStats.proLockActors.size,
    proDialogFromLock: coachChatStats.proDialogFromLock,
  },
  retention: retentionSummary,
  retentionFeatures: {
    feelCheckins: retentionFeatureStats.feelCheckins,
    feelActors: retentionFeatureStats.feelActors.size,
    feelBreakdown: retentionFeatureStats.feelBreakdown,
    microToggles: retentionFeatureStats.microToggles,
    microActors: retentionFeatureStats.microActors.size,
    microCopyYesterday: retentionFeatureStats.microCopyYesterday,
    fatLossSettingChanges: retentionFeatureStats.fatLossSettingChanges,
    strengthCalendarAdds: retentionFeatureStats.strengthCalendarAdds,
    strengthCalendarActors: retentionFeatureStats.strengthCalendarActors.size,
    impressionAdds: retentionFeatureStats.impressionAdds,
    impressionActors: retentionFeatureStats.impressionActors.size,
    nutrPrefAdds: retentionFeatureStats.nutrPrefAdds,
    nutrPrefActors: retentionFeatureStats.nutrPrefActors.size,
    aiNutrAdviceCalls: retentionFeatureStats.aiNutrAdviceCalls,
    aiNutrAdviceActors: retentionFeatureStats.aiNutrAdviceActors.size,
    aiNutrMemoryCaptures: retentionFeatureStats.aiNutrMemoryCaptures,
    stravaWritebacks: retentionFeatureStats.stravaWritebacks,
    stravaWritebackActors: retentionFeatureStats.stravaWritebackActors.size,
    stravaWritebackFromModal: retentionFeatureStats.stravaWritebackFromModal,
    pwaLaunches: retentionFeatureStats.pwaLaunches,
    pwaActors: retentionFeatureStats.pwaActors.size,
    onboardingTakeovers: retentionFeatureStats.onboardingTakeovers,
    onboardingByFocus: retentionFeatureStats.onboardingByFocus,
    postRideHookImpressions: retentionFeatureStats.postRideHookImpressions,
    postRideHookActors: retentionFeatureStats.postRideHookActors.size,
    postRideHookBuckets: retentionFeatureStats.postRideHookBuckets,
  },
  pageStaySec: Array.from(pageDurations.entries()).map(([route, arr]) => {
    const sorted = [...arr].sort((a, b) => a - b);
    const avgSec = Math.round((arr.reduce((s, n) => s + n, 0) / arr.length) / 100) / 10;
    const medSec = Math.round(sorted[Math.floor(sorted.length / 2)] / 100) / 10;
    return { route, views: arr.length, avgSec, medSec };
  }),
  daily: Array.from(dailyMap.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(-14)
    .map(([date, d]) => ({
      date,
      uv: d.anons.size,
      dau: d.users.size,
      pv: d.pv,
      events: d.events,
    })),
};

if (asJson) {
  console.log(JSON.stringify(summary, null, 2));
  process.exit(0);
}

const pct = (num, den) => (den > 0 ? `${((num / den) * 100).toFixed(1)}%` : '—');
const displayWidth = (str) => {
  let w = 0;
  for (const ch of String(str)) {
    const code = ch.codePointAt(0) || 0;
    w +=
      code >= 0x1100 &&
      (code <= 0x115f ||
        code === 0x2329 ||
        code === 0x232a ||
        (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
        (code >= 0xac00 && code <= 0xd7a3) ||
        (code >= 0xf900 && code <= 0xfaff) ||
        (code >= 0xfe10 && code <= 0xfe19) ||
        (code >= 0xfe30 && code <= 0xfe6f) ||
        (code >= 0xff00 && code <= 0xff60) ||
        (code >= 0xffe0 && code <= 0xffe6) ||
        (code >= 0x20000 && code <= 0x2fffd) ||
        (code >= 0x30000 && code <= 0x3fffd))
        ? 2
        : 1;
  }
  return w;
};
const padDisplayEnd = (str, width) => {
  const s = String(str);
  return s + ' '.repeat(Math.max(0, width - displayWidth(s)));
};

console.log('══════════════════════════════════════════════════════════════');
console.log('  CyclingHub 产品埋点分析报告');
console.log(`  数据源: ${summary.filePath}`);
console.log(`  统计范围: ${summary.range}`);
console.log('══════════════════════════════════════════════════════════════\n');

console.log('【1. 核心总览】');
console.log(`  总事件数: ${summary.totalEvents} (前端 ${summary.clientEvents} / 服务端 ${summary.serverEvents}${parseErrors ? ` / 坏行 ${parseErrors}` : ''})`);
console.log(`  区间独立访客 UV (anonId): ${summary.uniqueVisitorsAnon} | 登录用户 (userId): ${summary.uniqueLoggedInUsers}`);
console.log(`  今日 (${todayDate}) UV: ${summary.todayUV} | 今日 DAU: ${summary.todayDAU}`);
console.log(`  终端分布 (去重): 移动端 ${summary.mobileActors} (${summary.mobileActorPct}%) | 桌面端 ${summary.desktopActors}`);
console.log(`  总报错事件: ${summary.totalErrors} (占比 ${summary.errorRatePct}%)`);
console.log(`  ICU-Strava 占位空数据命中: ${summary.stravaStubHits} 次 (${summary.stravaStubUsers} 人)\n`);

console.log('【2. 每日趋势】');
console.log('  日期        |   UV |  DAU |   PV |   事件');
for (const d of summary.daily) {
  console.log(
    `  ${d.date}  | ${String(d.uv).padStart(4)} | ${String(d.dau).padStart(4)} | ${String(d.pv).padStart(4)} | ${String(d.events).padStart(6)}`
  );
}
console.log('');

console.log('【3. 核心转化漏斗 (按去重用户/访客)】');
console.log('  注：口径为各步骤独立去重参与人数（含已登录老会话直达回访），后续步骤可能高于上一步，「较上步」超过 100% 属正常现象。');
const base = funnelSteps[0].count;
const funnelLabelWidth = Math.max(32, ...funnelSteps.map((s) => displayWidth(s.label))) + 2;
for (let i = 0; i < funnelSteps.length; i++) {
  const s = funnelSteps[i];
  const prev = i > 0 ? funnelSteps[i - 1].count : s.count;
  const label = padDisplayEnd(s.label, funnelLabelWidth);
  console.log(
    `  ${String(i + 1).padStart(2)}. ${label} ${String(s.count).padStart(5)}  (较上步 ${pct(s.count, prev).padStart(6)} | 较访问 ${pct(s.count, base).padStart(6)})`
  );
}
console.log('');

console.log('【4. 高频事件排行 TOP 25】');
for (const row of summary.topEvents) {
  console.log(`  ${String(row.count).padStart(6)}  ${row.event}`);
}
console.log('');

if (summary.pageStaySec.length > 0) {
  console.log('【5. 页面停留时长 (秒)】');
  for (const r of summary.pageStaySec.sort((a, b) => b.avgSec - a.avgSec)) {
    console.log(`  ${r.route.padEnd(14)}  样本 ${String(r.views).padStart(4)} | 均值 ${r.avgSec}s | 中位 ${r.medSec}s`);
  }
  console.log('');
}

if (summary.authTriggers.length > 0) {
  console.log('【6. 登录弹窗触发来源】');
  for (const [k, v] of summary.authTriggers) {
    console.log(`  ${String(v).padStart(5)}  ${k}`);
  }
  console.log('');
}

if (summary.proTriggers.length > 0) {
  console.log('【7. Pro 弹窗触发来源】');
  for (const [k, v] of summary.proTriggers) {
    console.log(`  ${String(v).padStart(5)}  ${k}`);
  }
  if (summary.proDefaultSkus.length > 0) {
    console.log('  默认选中档位 (defaultSku):');
    for (const [k, v] of summary.proDefaultSkus) {
      console.log(`    ${String(v).padStart(5)}  ${k}`);
    }
  }
  console.log('');
}

if (summary.errors.length > 0) {
  console.log('【8. 报错事件明细】');
  for (const [k, v] of summary.errors) {
    console.log(`  ${String(v).padStart(5)}  ${k}`);
  }
  console.log('');
}

if (
  summary.coachChat.chipClicks > 0 ||
  summary.coachChat.sends > 0 ||
  summary.coachChat.mealAutoLogs > 0 ||
  summary.coachChat.proLocks > 0
) {
  const c = summary.coachChat;
  const undoRate = c.mealAutoLogs > 0 ? `${((c.mealUndos / c.mealAutoLogs) * 100).toFixed(1)}%` : '0%';
  console.log('【9. 首页 AI 私教对话 & 一句话自动记账】');
  console.log(`  快捷建议点击 (coach_chat_chip_click): ${c.chipClicks} 次 (${c.chipActors} 人)`);
  for (const [k, v] of c.chipBreakdown) {
    console.log(`    ${String(v).padStart(4)}  ${k}`);
  }
  console.log(`  发送私教对话 (coach_chat_send): ${c.sends} 次 (${c.sendActors} 人)`);
  console.log(`  一句话记餐成功: ${c.mealAutoLogs} 次 (${c.mealAutoLogActors} 人) | 撤销 ${c.mealUndos} 次 (误触率 ${undoRate})`);
  console.log(`  一句话记力量: ${c.strengthAutoLogs} 次 (${c.strengthAutoLogActors} 人) | 一句话记微量元素: ${c.microAutoLogs} 次 (${c.microAutoLogActors} 人)`);
  console.log(`  触达每日免费上限 (pro_lock): ${c.proLocks} 次 (${c.proLockActors} 人) -> 打开 Pro 弹窗 ${c.proDialogFromLock} 次\n`);
}

{
  const r = summary.retention;
  const f = summary.retentionFeatures;
  console.log('【10. 留存队列 (登录用户) & 专项改造成效看板】');
  console.log(
    `  近7天 WAU: ${r.wau7} 人 | 今日 DAU/WAU 粘性: ${r.dauOverWauPct}% | 周均活跃天数 L7: ${r.avgActiveDaysL7} 天 (1天:${r.l7Buckets.d1} / 2-3天:${r.l7Buckets.d2_3} / 4+天:${r.l7Buckets.d4_plus})`
  );
  console.log(
    `  区间新出现用户留存: 次日 D1 ${r.d1Retained}/${r.d1Eligible} (${pct(r.d1Retained, r.d1Eligible)}) | 3日回访 ${r.d3Retained}/${r.d3Eligible} (${pct(r.d3Retained, r.d3Eligible)}) | 7日回访 ${r.d7Retained}/${r.d7Eligible} (${pct(r.d7Retained, r.d7Eligible)})`
  );
  console.log(`  PWA 桌面直开 (?source=pwa): ${f.pwaLaunches} 次 (${f.pwaActors} 人)`);
  console.log(
    `  首连30秒私教接管: ${f.onboardingTakeovers} 次 [涨FTP ${f.onboardingByFocus.boost_ftp} / 保功率减重 ${f.onboardingByFocus.watts_safe_fat_loss} / 备战比赛 ${f.onboardingByFocus.race_prep} / 稍后 ${f.onboardingByFocus.dismiss}]`
  );
  console.log(
    `  骑后30秒开场曝光 (post_ride_hook_impression): ${f.postRideHookImpressions} 次 (${f.postRideHookActors} 人) [当天 ${f.postRideHookBuckets.today} / 昨天 ${f.postRideHookBuckets.yesterday} / 2天+ ${f.postRideHookBuckets.older_2d_plus}]`
  );
  console.log(
    `  1秒主观体感打卡: ${f.feelCheckins} 次 (${f.feelActors} 人) [轻松 ${f.feelBreakdown.fresh} / 刚好 ${f.feelBreakdown.normal} / 偏沉 ${f.feelBreakdown.heavy}]`
  );
  console.log(
    `  微量元素1秒打卡: ${f.microToggles} 次 (${f.microActors} 人) | 复刻昨日 ${f.microCopyYesterday} 次 | 动态减脂设置调整 ${f.fatLossSettingChanges} 次`
  );
  console.log(
    `  力量日历登记: ${f.strengthCalendarAdds} 次 (${f.strengthCalendarActors} 人) | 记忆沉淀: +印象 ${f.impressionAdds} / +饮食偏好 ${f.nutrPrefAdds} / AI自动捕获偏好 ${f.aiNutrMemoryCaptures} 次`
  );
  console.log(
    `  AI 灵活营养师调用: ${f.aiNutrAdviceCalls} 次 (${f.aiNutrAdviceActors} 人) | Strava 回写执行: ${f.stravaWritebacks} 次 (${f.stravaWritebackActors} 人，其中单场弹窗直推 ${f.stravaWritebackFromModal} 次)\n`
  );
}
