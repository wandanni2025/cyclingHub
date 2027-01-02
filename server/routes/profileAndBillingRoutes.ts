/**
 * Profile, Continuous-Window eFTP & Domestic Redeem/Billing Routes (`/api/profile`, `/api/ftp/*`, `/api/membership/*`).
 */
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getServerConfig } from '../config/env.ts';
import {
  buildClearSessionCookie,
  buildSessionCookie,
  hashPassword,
  maskAccount,
  normalizeAccount,
  normalizePhone,
  readSessionTokenFromReq,
  verifyPassword,
} from '../services/auth.ts';
import {
  classifyErrorCategory,
  ingestClientEvents,
  trackServerEvent,
  type RawClientAnalyticsEvent,
} from '../services/analytics.ts';
import {
  addScheduledWorkout,
  bindEmailAndPassword,
  checkRedeemRateLimit,
  computeStackedMembership,
  consumeRedeemCode,
  countConnectedStravaAthletes,
  createSessionForUser,
  createUserAccount,
  dedupeUserScheduledWorkouts,
  deleteMicronutrientEntries,
  deleteScheduledWorkout,
  deleteSessionByToken,
  deleteStrengthActivity,
  disconnectProvider,
  findUserByAccount,
  findUserById,
  findUserIdByStravaAthleteId,
  fulfillWechatPayOrder,
  getDefaultCoachMemory,
  getEmpiricalPool,
  getSafeAuthUser,
  getSafeClientState,
  getUserState,
  upsertScheduledWorkout,
  issueSmsOtp,
  loadMultiUserDb,
  MEMBERSHIP_SKUS,
  readConnectionTokens,
  reconcileUserScheduledWorkouts,
  recordPendingWechatPayOrder,
  recordRedeemFailure,
  resolveDomesticPayPolicy,
  resolveSessionUser,
  saveConnectionTokens,
  saveUserState,
  toggleMicronutrientEntry,
  updateScheduledWorkout,
  upsertMicronutrientEntries,
  upsertRealActivities,
  upsertStrengthActivities,
  verifySmsOtp,
  type RedeemSku,
  type StoredUserAccount,
} from '../services/store.ts';
import { FitSkipError, parseFitActivityBuffer } from '../services/fitParser.ts';
import {
  addDaysYmd,
  buildCalendarRangePayload,
  estimateWorkoutTssAndKj,
  getMondayOfWeekYmd,
} from '../engines/calendarEngine.ts';
import {
  buildDailyReviewPayload,
  buildMonthlyReviewPayload,
  buildWeeklyReviewPayload,
  getCstDateAndHour,
  getIsoWeekKey,
  resolveLatestPushableWeek,
  shiftIsoWeekKey,
} from '../engines/periodicReviewEngine.ts';
import {
  buildUnsubscribeHtmlPage,
  getEmailProviderStatus,
  isPlaceholderOrInvalidEmail,
  sendWeeklyReportEmail,
  signUnsubscribeToken,
  verifyUnsubscribeToken,
} from '../services/weeklyReportMailer.ts';
import {
  buildHexagonReport,
  type CohortFilter,
} from '../engines/hexagonBenchmark.ts';
import {
  applyPlanRevisionOps,
  applySingleDayQuickAction,
  evaluateDynamicAdjustmentAlert,
  findUndoableReplacementTarget,
  generateRacePlan,
  healWorkoutObject,
  recommendGpxSpecialtyWorkouts,
  restorePlanDayFromSnapshot,
  selectUnriddenIcuSyncedDaysForRemoval,
  snapshotPlanDay,
} from '../engines/racePlanEngine.ts';
import {
  detectStimulusEmphasis,
  STIMULUS_EMPHASIS_LABELS,
} from '../engines/goalWorkoutComposer.ts';
import {
  enrichGpxRecsWithCoachNotes,
  enrichPlanWithCoachNotes,
  enrichTodayCoachWithNotes,
} from '../../src/utils/coachWorkoutNotes.ts';
import { findMatchingScheduledWorkoutIndex } from '../../src/utils/scheduledWorkoutDedup.ts';
import {
  applyFatigueDowngradeToScheduled,
  buildRecoveryZ2Workout,
  detectFatigueScheduleConflict,
  undoFatigueDowngradeFromScheduled,
} from '../../src/utils/fatigueDowngrade.ts';
import { buildLast30DaysAudit } from '../engines/trainingAudit.ts';
import { estimateCurrentFtp } from '../engines/ftpEstimator.ts';
import { buildProgressCompareReport } from '../engines/progressCompare.ts';
import {
  composeCustomWorkoutsForPlan,
  CURRENT_AI_REVIEW_VERSION,
  fallbackParseEnglishMeal,
  generateDailyCoachChatReply,
  generateHexagonCoachAdvice,
  generateNutritionAiAdvice,
  generateRaceCoachBrief,
  generateRiduckOneLiner,
  generateSingleRideAiReview,
  generateTodayCoachDecision,
  chatForRacePlanIntake,
  parseMealWithAi,
  resolveSafeAudioFormat,
  reviseTrainingPlanWithAi,
  transcribeStepFunAudio,
} from '../services/stepfunClient.ts';
import {
  buildDeterministicCoachChatReply,
  buildDeterministicMealCoachReply,
  detectFalseMealLogClaim,
  detectMealLogIntent,
  getActiveDayCoachMessages,
  inferMealSlotFromText,
  MAX_COACH_CHAT_MESSAGES,
  resolveCoachChatQuota,
  resolveMealReferenceFromLogs,
  stripMealCommandWrapper,
} from '../engines/coachChat.ts';
import {
  extractUserHandwrittenNote,
  mergeStravaDescription,
  renderRiduckBlock,
} from '../engines/stravaWriteback.ts';
import {
  buildRaceCarbLoadPlan,
  calculateDailyNutrition,
  calculateGoalAwareDailyBudget,
  composeComboFoodName,
  detectSaveComboIntent,
  fallbackParseChineseMeal,
  matchCustomFoodsFromMealText,
  stripSaveComboCommand,
  suggestGapFillMeals,
} from '../engines/nutrition.ts';
import {
  connectAndSyncFromLocalDevEnv,
  connectIcuWithApiKey,
  deleteIcuPlannedEvent,
  enrichActivityDetailOnDemand,
  exchangeIcuOAuthCode,
  exchangeStravaOAuthCode,
  executeRiduckWriteback,
  getIcuFtpSyncStatus,
  getUserSyncStatus,
  importIcuCalendarEvents,
  loginWithIcuApiKey,
  loginWithLocalDevCredentials,
  processStravaWebhookActivity,
  refreshEmpiricalBenchmarkForUser,
  syncFtpToIcu,
  syncNativeWorkoutToIcu,
  syncNutritionNoteToIcu,
  syncRealIcuActivities,
  syncRealStravaActivities,
  triggerBackgroundSync,
} from '../services/overseasRelay.ts';
import {
  buildAthleteDossier,
} from '../coach/brain/athleteDossier.ts';
import {
  buildMicronutrientEntriesFromLlmLogs,
  buildStrengthRecordFromLlmLog,
} from '../coach/llmActions.ts';
import {
  buildFallbackCalendarOpsIfNeeded,
  buildHabitAndRecoverySafeCandidates,
  buildPersonalWeekHabitBlueprint,
  buildPureSteadyZ2Workout,
  buildStructuredWorkoutFromTitleSpec,
  evaluateDayIntensityEligibility,
  executeCoachCalendarOps,
  extractExplicitTodayPlannedMin,
  formatPlannedWorkoutDetailForCoach,
  getIsoWeekday,
  getMondayOfWeek,
  isHighIntensityWorkout,
  isPureAerobicWorkout,
  resolveHabitTargetDurationMin,
  shiftYmdUtc,
} from '../coach/calendarOps.ts';
import {
  commitGlobalMemoryOps,
  ensureCoachBrain,
  extractDeterministicMemoryOps,
} from '../coach/brain/memoryBus.ts';
import { buildWeeklyEffortPayoffSummary } from '../../src/utils/coachOnboardingPayoff.ts';
import { sanitizeFuelPantry } from '../../src/utils/multiGelPlanner.ts';
import {
  buildFuelPantryPluginMemoryOps,
  buildMicronutrientPluginMemoryOps,
  buildNutritionPluginMemoryOps,
  buildRideReviewPluginMemoryOps,
  buildStrengthSyncPluginMemoryOps,
  buildSubjectiveFeelPluginMemoryOps,
  detectAndParseMicronutrientLog,
  detectAndParseStrengthLog,
  MICRONUTRIENT_CATALOG,
} from '../coach/plugins/index.ts';
import type {
  ActivityRecord,
  CoachChatLoggedMicronutrients,
  CoachChatLoggedStrength,
  CoachChatSavedCustomFood,
  CoachMemoryOp,
  CoachOnboardingFocus,
  CustomFoodItem,
  CustomFoodLinkedMicro,
  DailyNutritionDashboard,
  FoodItemEstimate,
  GpxRouteProfile,
  HexagonDimensionKey,
  HexagonReport,
  MealLogEntry,
  MealSlot,
  MicronutrientKey,
  MicronutrientLogEntry,
  NutritionGoal,
  PlanDayQuickAction,
  RacePlanInput,
  ScheduledWorkoutSource,
  StravaWritebackSettings,
  StrengthActivityRecord,
  Workout,
} from '../../src/types.ts';


import {
  createWechatNativePayOrder,
  findReusablePendingWechatOrder,
  generateWechatOutTradeNo,
  getWechatPayOrder,
  markWechatPayOrderStatus,
  queryWechatPayOrderByOutTradeNo,
  resolveOrderExpireMs,
  resolveTrialToAnnualCreditYuan,
  resolveWechatPaySkuAmount,
} from '../services/wechatPay.ts';
import {
  buildMicroEntriesFromLinked,
  buildNutritionDashboardForUser,
  buildUserActivitySignature,
  buildWeeklyEmailPrefs,
  cfg,
  executeWritebackEn,
  getAuthUser,
  getClientIp,
  getClientStateWithSync,
  hasChineseChars,
  hydrateWorkoutServerSide,
  icuChatCalendarRefreshAt,
  legacyIcuBackfillAttempted,
  loadServerWorkoutCatalog,
  localizeHexagonDimNoteEn,
  localizeHexagonReportEn,
  progressReportCache,
  radarReportCache,
  readBodyBuffer,
  readJsonBody,
  resolveRequestLocale,
  resolveSafeCoachDate,
  sanitizeLinkedMicros,
  sendJson,
  setBoundedCache,
  upsertCustomFoodInState,
  VALID_MICRO_KEYS,
  voiceTranscribeRateMap,
  type ApiRequestContext,
  type AuthedApiRequestContext,
} from '../http/sharedContext.ts';


export async function handleProfileAndBillingRoutes(ctx: AuthedApiRequestContext): Promise<boolean> {
  const { req, res, parsedUrl, pathname, allowOrigin, authUser, uid, buildNutritionDashboardForDate } = ctx;
  void parsedUrl;
  await (async () => {
    // ── Athlete Profile & Account Email/Password Binding ──
    if (req.method === 'POST' && pathname === '/api/auth/set-email-password') {
      const body = await readJsonBody<{ email?: string; password?: string }>(req);
      if (body.password && body.password.length < 6) {
        return sendJson(res, 400, { error: '密码长度至少为 6 位' }, allowOrigin);
      }
      const updated = bindEmailAndPassword(uid, {
        email: body.email,
        passwordHash: body.password ? hashPassword(body.password) : undefined,
      });
      trackServerEvent('server_account_set_password', {
        userId: uid,
        path: pathname,
        props: {
          hasEmailUpdate: Boolean(body.email),
          hasPasswordUpdate: Boolean(body.password),
        },
      });
      return sendJson(res, 200, { ok: true, user: getSafeAuthUser(updated) }, allowOrigin);
    }

    if (req.method === 'PATCH' && pathname === '/api/profile') {
      const body = await readJsonBody(req);
      const st = getUserState(uid);
      const allowed = ['nickname', 'gender', 'ageGroup', 'weightKg', 'province', 'ftp'] as const;
      const updatedFields: string[] = [];
      for (const k of allowed) {
        if (body[k] !== undefined) {
          (st.profile as any)[k] = body[k];
          updatedFields.push(k);
        }
      }
      saveUserState(uid, st);
      trackServerEvent('server_profile_update', {
        userId: uid,
        path: pathname,
        props: {
          fields: updatedFields,
          ftp: st.profile.ftp,
          weightKg: st.profile.weightKg,
        },
      });
      return sendJson(res, 200, { profile: st.profile }, allowOrigin);
    }

    // ── Continuous-Window eFTP Estimation & One-Click Sync ─
    if (req.method === 'GET' && pathname === '/api/ftp/estimate') {
      const daysParam = Number(parsedUrl.searchParams.get('days') || '42');
      const lookbackDays = Number.isFinite(daysParam) ? Math.min(180, Math.max(14, Math.round(daysParam))) : 42;
      const st = getUserState(uid);
      const report = estimateCurrentFtp({
        activities: st.activities,
        currentFtp: st.profile.ftp,
        weightKg: st.profile.weightKg,
        lookbackDays,
      });
      const icuStatus = await getIcuFtpSyncStatus(uid);
      trackServerEvent('server_ftp_estimate', {
        userId: uid,
        path: pathname,
        props: {
          lookbackDays,
          hasEstimate: report.estimatedFtp !== null,
          confidence: report.confidence,
        },
      });
      return sendJson(
        res,
        200,
        {
          ok: true,
          report,
          syncTargets: {
            icu: icuStatus,
            strava: {
              connected: Boolean(st.connections.strava.connected),
              apiWriteSupported: false,
              note: 'Strava 官方 API 仅支持读取 FTP、暂不开放第三方写入；同步到 Intervals.icu 后，下发至 Zwift / Garmin / 高驰 / Wahoo 的 %FTP 课表都会自动按新 FTP 换算。',
            },
          },
        },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/ftp/sync') {
      const body = await readJsonBody<{
        ftp?: number;
        syncToIcu?: boolean;
        syncIndoorFtp?: boolean;
      }>(req);
      const targetFtp = Math.round(Number(body.ftp));
      if (!Number.isFinite(targetFtp) || targetFtp < 80 || targetFtp > 600) {
        return sendJson(res, 400, { error: '请输入有效的 FTP 数值（80–600 W）' }, allowOrigin);
      }
      const st = getUserState(uid);
      st.profile.ftp = targetFtp;
      if (st.activePlan?.input) {
        st.activePlan.input.ftp = targetFtp;
      }
      saveUserState(uid, st);

      let icuSync: {
        attempted: boolean;
        synced: boolean;
        needsReauth?: boolean;
        verifiedFtp?: number | null;
        verifiedIndoorFtp?: number | null;
        error?: string;
      } = { attempted: false, synced: false };

      if (body.syncToIcu && st.connections.icu.connected) {
        icuSync = await syncFtpToIcu(uid, targetFtp, {
          syncIndoorFtp: Boolean(body.syncIndoorFtp),
        });
      }

      trackServerEvent('server_ftp_sync', {
        userId: uid,
        path: pathname,
        props: {
          ftp: targetFtp,
          syncToIcu: Boolean(body.syncToIcu),
          icuSynced: icuSync.synced,
          needsReauth: Boolean(icuSync.needsReauth),
        },
      });

      return sendJson(
        res,
        200,
        {
          ok: true,
          profile: st.profile,
          icuSync,
        },
        allowOrigin
      );
    }

    // ── Membership: One-Time Redeem Code Pool & Domestic Payment ──
    if (req.method === 'POST' && pathname === '/api/membership/redeem') {
      const clientIp = getClientIp(req);
      const userLimit = checkRedeemRateLimit(`user:${uid}`, 8);
      const ipLimit = clientIp ? checkRedeemRateLimit(`ip:${clientIp}`, 20) : { allowed: true, retryAfterSec: 0 };
      if (!userLimit.allowed || !ipLimit.allowed) {
        const retrySec = Math.max(userLimit.retryAfterSec, ipLimit.retryAfterSec);
        const waitMin = Math.max(1, Math.ceil(retrySec / 60));
        trackServerEvent('server_pro_redeem_fail', {
          userId: uid,
          path: pathname,
          props: { reason: 'rate_limited', retryAfterSec: retrySec },
        });
        return sendJson(
          res,
          429,
          { error: `尝试次数过多，请 ${waitMin} 分钟后再试`, code: 'RATE_LIMITED' },
          allowOrigin,
          { 'Retry-After': String(retrySec) }
        );
      }

      const { code } = await readJsonBody<{ code?: string }>(req);
      const rawInput = String(code || '');
      const st = getUserState(uid);
      const consumed = consumeRedeemCode({
        rawCode: rawInput,
        userId: uid,
        allowLegacyCodes: cfg.allowLegacyRedeemCodes,
      });
      if (!consumed.ok) {
        recordRedeemFailure(`user:${uid}`);
        if (clientIp) recordRedeemFailure(`ip:${clientIp}`);
        trackServerEvent('server_pro_redeem_fail', {
          userId: uid,
          path: pathname,
          props: { codeLen: rawInput.trim().length, reason: consumed.reason },
        });
        return sendJson(res, 400, { error: consumed.error, code: consumed.reason.toUpperCase() }, allowOrigin);
      }

      const nowIso = new Date().toISOString();
      const stacked = computeStackedMembership({
        currentTier: st.profile.membership,
        currentExpiresAt: st.profile.proExpiresAt,
        addTier: consumed.tier,
        addDays: consumed.days,
      });
      st.profile.membership = stacked.membership;
      st.profile.proExpiresAt = stacked.proExpiresAt;
      if (!st.usedRedeemCodes.includes(consumed.code)) st.usedRedeemCodes.push(consumed.code);
      st.orders.unshift({
        orderNo: `${consumed.channel === 'mbd_redeem' ? 'MBD' : 'RDM'}${Date.now()}${crypto
          .randomBytes(2)
          .toString('hex')
          .toUpperCase()}`,
        sku: consumed.sku,
        channel: consumed.channel,
        amountYuan: consumed.priceYuan,
        status: 'paid',
        createdAt: nowIso,
        paidAt: nowIso,
      });
      saveUserState(uid, st);
      trackServerEvent('server_pro_redeem_success', {
        userId: uid,
        path: pathname,
        props: {
          source: consumed.source,
          sku: consumed.sku,
          channel: consumed.channel,
          tier: stacked.membership,
          days: consumed.days,
          extended: stacked.extended,
          label: consumed.label,
        },
      });
      return sendJson(
        res,
        200,
        {
          ok: true,
          sku: consumed.sku,
          label: consumed.label,
          days: consumed.days,
          extended: stacked.extended,
          proExpiresAt: stacked.proExpiresAt,
          profile: st.profile,
        },
        allowOrigin
      );
    }

    // ── WeChat Pay APIv3 Native QR Checkout & Order Status Poll ──
    if (req.method === 'POST' && pathname === '/api/membership/wechat-pay/native') {
      if (!cfg.wechatPay.configured) {
        return sendJson(
          res,
          503,
          {
            error: '微信支付商户号尚未完成配置，暂请通过兑换码激活 Pro',
            code: 'WECHAT_PAY_NOT_CONFIGURED',
          },
          allowOrigin
        );
      }

      const { sku, forceNew } = await readJsonBody<{ sku?: RedeemSku; forceNew?: boolean }>(req);
      if (!sku || !MEMBERSHIP_SKUS[sku]) {
        return sendJson(res, 400, { error: '无效会员套餐 SKU' }, allowOrigin);
      }

      const stForPay = getUserState(uid);
      const trialCreditYuan = resolveTrialToAnnualCreditYuan({
        membership: stForPay.profile.membership,
        proExpiresAt: stForPay.profile.proExpiresAt,
        orders: stForPay.orders,
        promoActive: cfg.wechatPay.promoActive,
      });
      const pricing = resolveWechatPaySkuAmount(sku, cfg.wechatPay.promoActive, trialCreditYuan);
      const nowMs = Date.now();
      if (!forceNew) {
        const reusable = findReusablePendingWechatOrder({
          userId: uid,
          sku,
          amountFen: pricing.amountFen,
          nowMs,
        });
        if (reusable) {
          return sendJson(
            res,
            200,
            {
              ok: true,
              reused: true,
              orderNo: reusable.orderNo,
              sku: reusable.sku,
              label: reusable.label,
              days: reusable.days,
              amountYuan: reusable.amountYuan,
              amountFen: reusable.amountFen,
              codeUrl: reusable.codeUrl,
              expiresAt: reusable.expiresAt,
            },
            allowOrigin
          );
        }
      }

      const orderNo = generateWechatOutTradeNo(nowMs);
      const expiresAtMs = resolveOrderExpireMs(nowMs);
      const description = `CyclingHub ${pricing.label}`;
      const { codeUrl } = await createWechatNativePayOrder(cfg.wechatPay, {
        outTradeNo: orderNo,
        description,
        amountFen: pricing.amountFen,
        attach: `${uid}:${sku}`,
        expiresAtMs,
      });

      const created = recordPendingWechatPayOrder({
        orderNo,
        userId: uid,
        sku,
        label: pricing.label,
        tier: pricing.tier,
        days: pricing.days,
        amountFen: pricing.amountFen,
        amountYuan: pricing.amountYuan,
        codeUrl,
        status: 'pending',
        createdAt: new Date(nowMs).toISOString(),
        expiresAt: new Date(expiresAtMs).toISOString(),
      });

      trackServerEvent('server_pro_wechat_native_create', {
        userId: uid,
        path: pathname,
        props: {
          sku: created.sku,
          amountYuan: created.amountYuan,
          promoActive: cfg.wechatPay.promoActive,
        },
      });

      return sendJson(
        res,
        200,
        {
          ok: true,
          reused: false,
          orderNo: created.orderNo,
          sku: created.sku,
          label: created.label,
          days: created.days,
          amountYuan: created.amountYuan,
          amountFen: created.amountFen,
          codeUrl: created.codeUrl,
          expiresAt: created.expiresAt,
        },
        allowOrigin
      );
    }

    if (req.method === 'GET' && pathname.startsWith('/api/membership/wechat-pay/order/')) {
      const orderNo = decodeURIComponent(
        pathname.slice('/api/membership/wechat-pay/order/'.length)
      ).trim();
      const order = getWechatPayOrder(orderNo);
      if (!order || order.userId !== uid) {
        return sendJson(res, 404, { error: '未找到对应支付订单', code: 'ORDER_NOT_FOUND' }, allowOrigin);
      }

      if (order.status === 'paid') {
        const st = getUserState(uid);
        return sendJson(
          res,
          200,
          {
            ok: true,
            status: 'paid',
            order: {
              orderNo: order.orderNo,
              sku: order.sku,
              label: order.label,
              days: order.days,
              amountYuan: order.amountYuan,
              paidAt: order.paidAt,
            },
            proExpiresAt: st.profile.proExpiresAt,
            profile: st.profile,
          },
          allowOrigin
        );
      }

      const nowMs = Date.now();
      const forceSync = parsedUrl.searchParams.get('force') === '1';
      const lastSyncMs = order.lastSyncedAt ? Date.parse(order.lastSyncedAt) : 0;
      const shouldQueryRemote =
        cfg.wechatPay.configured &&
        order.status === 'pending' &&
        (forceSync || nowMs - lastSyncMs >= 3000);

      if (shouldQueryRemote) {
        try {
          const remote = await queryWechatPayOrderByOutTradeNo(cfg.wechatPay, order.orderNo);
          markWechatPayOrderStatus(order.orderNo, { lastSyncedAt: new Date(nowMs).toISOString() });
          if (
            remote.trade_state === 'SUCCESS' &&
            (!remote.mchid || remote.mchid === cfg.wechatPay.mchId) &&
            (!remote.appid || remote.appid === cfg.wechatPay.appId)
          ) {
            const fulfilled = fulfillWechatPayOrder({
              orderNo: order.orderNo,
              transactionId: remote.transaction_id,
              payerOpenId: remote.payer?.openid,
              paidFen: remote.amount?.total,
              paidAtIso: remote.success_time,
            });
            if (fulfilled.ok) {
              if (!fulfilled.alreadyPaid) {
                trackServerEvent('server_pro_wechat_pay_success', {
                  userId: uid,
                  path: pathname,
                  props: {
                    via: 'active_query',
                    sku: fulfilled.order.sku,
                    amountYuan: fulfilled.order.amountYuan,
                    days: fulfilled.order.days,
                    extended: fulfilled.extended,
                  },
                });
              }
              return sendJson(
                res,
                200,
                {
                  ok: true,
                  status: 'paid',
                  extended: fulfilled.extended,
                  order: {
                    orderNo: fulfilled.order.orderNo,
                    sku: fulfilled.order.sku,
                    label: fulfilled.order.label,
                    days: fulfilled.order.days,
                    amountYuan: fulfilled.order.amountYuan,
                    paidAt: fulfilled.order.paidAt,
                  },
                  proExpiresAt: fulfilled.profile.proExpiresAt,
                  profile: fulfilled.profile,
                },
                allowOrigin
              );
            }
          } else if (remote.trade_state === 'CLOSED' || remote.trade_state === 'REVOKED') {
            markWechatPayOrderStatus(order.orderNo, { status: 'closed' });
            return sendJson(
              res,
              200,
              {
                ok: true,
                status: 'closed',
                order: {
                  orderNo: order.orderNo,
                  sku: order.sku,
                  label: order.label,
                  amountYuan: order.amountYuan,
                },
              },
              allowOrigin
            );
          }
        } catch {
          // Keep returning pending on transient WeChat query hiccups; client keeps polling
        }
      }

      if (order.status === 'pending' && Number.isFinite(Date.parse(order.expiresAt)) && nowMs > Date.parse(order.expiresAt)) {
        markWechatPayOrderStatus(order.orderNo, { status: 'expired' });
        return sendJson(
          res,
          200,
          {
            ok: true,
            status: 'expired',
            order: {
              orderNo: order.orderNo,
              sku: order.sku,
              label: order.label,
              amountYuan: order.amountYuan,
            },
          },
          allowOrigin
        );
      }

      return sendJson(
        res,
        200,
        {
          ok: true,
          status: order.status,
          order: {
            orderNo: order.orderNo,
            sku: order.sku,
            label: order.label,
            days: order.days,
            amountYuan: order.amountYuan,
            expiresAt: order.expiresAt,
          },
        },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/membership/domestic-pay') {
      const payPolicy = resolveDomesticPayPolicy({
        nodeEnv: process.env.NODE_ENV,
        realPayConfigured: cfg.realDomesticPayConfigured,
      });
      if (!payPolicy.mockPayAllowed && !payPolicy.realPayConfigured) {
        trackServerEvent('server_pro_mock_pay_blocked', {
          userId: uid,
          path: pathname,
          props: { nodeEnv: process.env.NODE_ENV || 'unknown' },
        });
        return sendJson(
          res,
          403,
          {
            error: '线上已关闭模拟支付，请前往面包多购买兑换码并在弹窗内兑换激活 Pro',
            code: 'MOCK_PAY_DISABLED',
          },
          allowOrigin
        );
      }

      const { sku, channel, confirmMockPay } = await readJsonBody<{
        sku: RedeemSku;
        channel: 'alipay_f2f' | 'wechat_native';
        confirmMockPay?: boolean;
      }>(req);
      const spec = MEMBERSHIP_SKUS[sku];
      if (!spec) return sendJson(res, 400, { error: '无效会员套餐 SKU' }, allowOrigin);

      const st = getUserState(uid);
      const allowGrant = payPolicy.mockPayAllowed && Boolean(confirmMockPay);
      const orderNo = `CH${Date.now()}`;
      const order = {
        orderNo,
        sku,
        channel: channel || 'wechat_native',
        amountYuan: spec.priceYuan,
        status: allowGrant ? ('paid' as const) : ('pending' as const),
        createdAt: new Date().toISOString(),
        paidAt: allowGrant ? new Date().toISOString() : undefined,
      };
      st.orders.unshift(order);
      if (allowGrant) {
        const stacked = computeStackedMembership({
          currentTier: st.profile.membership,
          currentExpiresAt: st.profile.proExpiresAt,
          addTier: spec.tier,
          addDays: spec.days,
        });
        st.profile.membership = stacked.membership;
        st.profile.proExpiresAt = stacked.proExpiresAt;
      }
      saveUserState(uid, st);
      trackServerEvent('server_pro_order', {
        userId: uid,
        path: pathname,
        props: {
          sku,
          channel: order.channel,
          amountYuan: order.amountYuan,
          status: order.status,
        },
      });
      return sendJson(
        res,
        200,
        {
          ok: true,
          order,
          profile: st.profile,
          message: allowGrant
            ? `已完成「${spec.label}」国内收款（开发态验证开通）`
            : '已生成待支付订单，接入正式微信/支付宝商户私钥后返回真实收款二维码',
        },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/membership/reset-free') {
      if (process.env.NODE_ENV === 'production') {
        return sendJson(
          res,
          403,
          { error: '生产环境禁止直接清空会员状态', code: 'RESET_FREE_DISABLED' },
          allowOrigin
        );
      }
      const st = getUserState(uid);
      st.profile.membership = 'free';
      st.profile.proExpiresAt = null;
      saveUserState(uid, st);
      return sendJson(res, 200, { ok: true, profile: st.profile }, allowOrigin);
    }


  })();
  return res.writableEnded;
}
