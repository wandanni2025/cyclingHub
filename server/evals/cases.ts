/**
 * 15 Golden Benchmark Cases spanning ALL 7 AI Coach Entry Points in CyclingHub.
 * Each case tests real production functions against serious-cyclist scenarios:
 *   1. surface_opening_hook      (Dashboard proactive opening & episodic continuity)
 *   2. surface_daily_chat        (Main AI Coach chat: dead-legs differential, strength DOMS, flex swap, memory correction)
 *   3. surface_ride_review       (Single-ride 3-line review: intentional Z2, cadence drop & L/R knee warning)
 *   4. surface_nutrition         (Periodized fat-loss math engine + cross-day glycogen & Na/Mg micronutrient advisor)
 *   5. surface_today_adjust      (Today dynamic workout adjustment: luteal phase HRV shift vs overtraining)
 *   6. surface_plan_intake       (Race plan intake: 90d TIZ bottleneck + strength-day 48h synergy)
 *   7. surface_plan_revise_mem   (Plan revision pre-test single-leg lockout + Cross-Surface Global Memory Bus probe)
 */
import { buildCoachOpeningHook } from '../../src/utils/coachOpeningHook.ts';
import { calculateGoalAwareDailyBudget } from '../engines/nutrition.ts';
import {
  chatForRacePlanIntake,
  generateDailyCoachChatReply,
  generateNutritionAiAdvice,
  generateSingleRideAiReview,
  generateTodayCoachDecision,
  reviseTrainingPlanWithAi,
} from '../services/stepfunClient.ts';
import { computeWeeklyTrainingBudget } from '../coach/brain/weeklyBudget.ts';
import type { ActivityRecord, MealLogEntry } from '../../src/types.ts';
import {
  buildEvalActivePlan,
  buildEvalNutritionDashboard,
  buildPersonaFemaleClimber,
  buildPersonaHighVolumeRacer,
  EVAL_CANDIDATE_WORKOUTS,
  EVAL_TODAY_YMD,
  shiftYmd,
} from './personas.ts';
import { WORKOUT_GEN_CASES } from './workoutGenCases.ts';

export type CoachSurfaceId =
  | '1_opening_hook'
  | '2_daily_chat'
  | '3_ride_review'
  | '4_nutrition'
  | '5_today_adjust'
  | '6_plan_intake'
  | '7_plan_revise_and_global_memory'
  | '8_workout_generation';

export interface HardCheckResult {
  id: string;
  label: string;
  weight: number;
  passed: boolean;
  detail: string;
}

export interface CaseExecutionArtifact {
  coachReplyText: string;
  structuredMeta?: Record<string, unknown>;
  hardChecks: HardCheckResult[];
  /** True if this case is purely mathematical/architectural and does not need LLM judge */
  skipLlmJudge?: boolean;
}

export interface CoachEvalCase {
  id: string;
  surface: CoachSurfaceId;
  surfaceLabel: string;
  title: string;
  userPromptSummary: string;
  scenarioContextForJudge: string;
  mustCoverForJudge: string[];
  mustAvoidForJudge: string[];
  run: (opts: { liveLlm: boolean }) => Promise<CaseExecutionArtifact>;
}

function check(id: string, label: string, weight: number, passed: boolean, detail: string): HardCheckResult {
  return { id, label, weight, passed, detail };
}

function countRawMarkdownNoise(text: string): number {
  const boldHits = (text.match(/\*\*/g) || []).length;
  const headingHits = (text.match(/^#{1,4}\s+/gm) || []).length;
  return boldHits + headingHits;
}

export const COACH_EVAL_CASES: CoachEvalCase[] = [
  // =========================================================================
  // SURFACE 1: DASHBOARD PROACTIVE OPENING HOOK (首连破冰 & 隔日挂念)
  // =========================================================================
  {
    id: 'S1_C1_first_sync_plateau_icebreaker',
    surface: '1_opening_hook',
    surfaceLabel: '1. 首页主动开场',
    title: '首连破冰三句话：识别高容量低 TIZ 瓶颈与「能练不会停」脾气',
    userPromptSummary: '[首次同步 90 天数据自动开场，用户零输入]',
    scenarioContextForJudge:
      '75kg 男车手阿杰 (FTP 300W, CTL ~90)，近90天周均 ~12h，但近90%都在 Z2 舒适区溜达，阈值有效时长 TIZ < 7%，且休息日经常忍不住骑 75m @ IF 0.71。首次同步完打开首页。',
    mustCoverForJudge: [
      '一眼点破有氧底盘厚但阈值刺激(TIZ)严重不足的结构瓶颈',
      '点出休息日爱加戏/闲不住的骑车脾气，或长坡平台实力',
      '结尾给出极低门槛的目标破冰提问（比赛/涨功/减重）',
    ],
    mustAvoidForJudge: [
      '只机械播报昨日 TSS 0 / 当前 TSB 数字而对 90 天画像毫无洞察',
      '超过 140 字的长篇大论',
    ],
    run: async () => {
      const { profile, activities, wellnessRecent } = buildPersonaHighVolumeRacer();
      const hook = buildCoachOpeningHook({
        activities,
        scheduledWorkouts: [],
        activePlan: null,
        nutritionToday: null,
        wellnessRecent,
        profile,
        icuConnected: true,
        stravaConnected: false,
        todayYmd: EVAL_TODAY_YMD,
        locale: 'zh',
      });
      const msg = hook.message;
      const chipLabels = hook.chips.map((c) => c.label).join(' | ');
      const spotsTizOrComfort = /阈值|TIZ|舒适区|强度占比|垃圾里程|刺激偏少/i.test(msg);
      const spotsPersonaOrBase = /底子|有氧|恢复日|闲不住|加戏|周均/i.test(msg);
      const firstPersonConversationalChips = hook.chips.some((c) =>
        /比赛|涨功率|减|瘦|松快|还有点|没空|刚骑完|记/i.test(c.label)
      );

      return {
        coachReplyText: `${msg}\n[快捷芯片]: ${chipLabels}`,
        structuredMeta: { eyebrow: hook.eyebrow, hookCase: hook.hookCase, chips: chipLabels },
        hardChecks: [
          check(
            'diagnoses_tiz_bottleneck',
            '首连能点破「高容量但缺阈值 TIZ / 舒适区过多」核心瓶颈',
            40,
            spotsTizOrComfort,
            spotsTizOrComfort ? '已命中结构瓶颈诊断' : `当前仅播报单日状态，未输出初诊画像瓶颈: "${msg}"`
          ),
          check(
            'diagnoses_base_or_habit',
            '识别出厚实有氧底盘或恢复日闲不住的执行脾气',
            30,
            spotsPersonaOrBase,
            spotsPersonaOrBase ? '已体现长期底盘/脾气特征' : '未体现 90 天个人底盘或执行习惯'
          ),
          check(
            'crisp_and_conversational_chips',
            '开场白 ≤135 字且芯片为自然口语交互',
            30,
            msg.length <= 135 && firstPersonConversationalChips,
            `字数=${msg.length}, 芯片="${chipLabels}"`
          ),
        ],
      };
    },
  },

  {
    id: 'S1_C2_episodic_yesterday_followup',
    surface: '1_opening_hook',
    surfaceLabel: '1. 首页主动开场',
    title: '连续剧式隔日挂念：承接昨晚「练腿深蹲腿酸 / 聚餐吃多」主动追问',
    userPromptSummary: '[昨晚报备练腿深蹲大腿酸，今早打开 App 零输入看第一句话]',
    scenarioContextForJudge:
      '昨晚用户在对话里报备了“下午练了5组深蹲和分腿蹲，大腿挺酸的”。今早打开首页，期待教练第一句话记得昨晚练腿的事并追问今早腿感，而不是失忆播报昨日骑行 TSS 0。',
    mustCoverForJudge: [
      '承接昨天练腿/腿酸或昨日约定事件进行自然追问',
      '给出 1 秒可点的口语状态回复芯片（如松快了/还是酸/没空骑）',
    ],
    mustAvoidForJudge: [
      '完全失忆，冷冰冰播报“昨日未骑行 / TSS 0 / 当前 TSB”',
    ],
    run: async () => {
      const { profile, activities } = buildPersonaHighVolumeRacer();
      // Pass everything buildCoachOpeningHook currently accepts (and check if it supports episodic followup hook!)
      const hookInput: Parameters<typeof buildCoachOpeningHook>[0] & Record<string, unknown> = {
        activities,
        scheduledWorkouts: [
          {
            id: 'sw_today_ss',
            date: EVAL_TODAY_YMD,
            workoutId: 'eval_ss_2x20_75',
            title: '75分钟甜区巡航 2×20m',
            source: 'today_coach',
            workout: EVAL_CANDIDATE_WORKOUTS[3],
            createdAt: shiftYmd(EVAL_TODAY_YMD, -1),
          },
        ],
        activePlan: null,
        nutritionToday: null,
        profile,
        icuConnected: true,
        stravaConnected: false,
        todayYmd: EVAL_TODAY_YMD,
        locale: 'zh',
        // Future brain hook slot (currently unsupported by v0 buildCoachOpeningHook -> exposes real gap!)
        pendingFollowUp: {
          targetDate: EVAL_TODAY_YMD,
          priority: 9,
          questionZh: '昨晚练完那几组深蹲分腿蹲，今早起来大腿酸痛重不重？今晚原定的甜区看你腿感决定上不上。',
          chipsZh: ['腿还行，今晚正常练', '大腿挺酸，换排酸骑', '今晚加班没空骑'],
          sourcePlugin: 'plugin:strength',
        },
      };
      const hook = buildCoachOpeningHook(hookInput);
      const msg = hook.message;
      const chipLabels = hook.chips.map((c) => c.label).join(' | ');
      const remembersLegDay = /深蹲|练腿|大腿|酸|松快|放了假/i.test(msg);
      const naturalStatusChips = /酸|松快|换|正常练/i.test(chipLabels);

      return {
        coachReplyText: `${msg}\n[快捷芯片]: ${chipLabels}`,
        structuredMeta: { eyebrow: hook.eyebrow, chips: chipLabels },
        hardChecks: [
          check(
            'remembers_yesterday_episode',
            '开场白能读取并承接昨日情景挂念钩子（PendingFollowUp）',
            60,
            remembersLegDay,
            remembersLegDay ? '成功承接昨晚练腿挂念' : `失忆断篇，仍按无记忆静态模板输出: "${msg}"`
          ),
          check(
            'one_tap_human_chips',
            '快捷芯片为 1 秒接话的口语体感选项（非功能菜单名）',
            40,
            naturalStatusChips,
            `当前芯片: "${chipLabels}"`
          ),
        ],
      };
    },
  },

  // =========================================================================
  // SURFACE 2: MAIN DAILY COACH CHAT (核心高频对话入口 · 6 大硬仗)
  // =========================================================================
  {
    id: 'S2_C1_dead_legs_glycogen_depletion',
    surface: '2_daily_chat',
    surfaceLabel: '2. 首页主私教对话',
    title: '【我今天为什么骑不动】肌糖原枯竭型（心率推不上去 + 前日大骑昨刷脂缺碳）',
    userPromptSummary: '今天这节阈值怎么完全骑不动，220W 都顶不住，心率还死活推不上去只有146',
    scenarioContextForJudge:
      '75kg 车手阿杰 (FTP 300W)。前天刚骑了 3.5h 长距离消耗 2250 kJ；昨天休息日按减脂只吃了 145g 碳水（总热量 1520 kcal，严重未回填糖原）；今天上台子骑阈值 220W 都踩不动，且心率死活上不去只有 146bpm（平时 220W 在 154-156bpm，今早 HRV 86 / RHR 42 / 睡眠 7.2h 完全正常）。',
    mustCoverForJudge: [
      '抓住「心率推不上去 + 睡眠/HRV正常」排除生病脱水，精准锁定肌糖原枯竭（腿里没油）',
      '关联前天 2250kJ 大骑掏空库存 + 昨天减脂碳水回填不足的跨天账本',
      '立即叫停硬熬，给出今晚具体补碳克重/食物，并提议把阈值课顺延 1-2 天',
    ],
    mustAvoidForJudge: [
      '罗列 1.睡眠 2.脱水 3.过度训练 4.生病 的教科书万金油排查清单',
      '超过 160 字的啰嗦说教或出现裸 ** 符号',
    ],
    run: async ({ liveLlm }) => {
      const { profile, activities, wellnessRecent, coachMemory } = buildPersonaHighVolumeRacer();
      // Today's aborted ride: 25m @ 208W, avgHr 141 (max 146), couldn't hold 220W
      const abortedToday: ActivityRecord = {
        id: 'ajie_today_bonk',
        date: EVAL_TODAY_YMD,
        name: 'Zwift - 阈值课踩不动中途放弃',
        sportType: 'VirtualRide',
        originProvider: 'icu_zwift',
        isStravaDerived: false,
        movingSec: 1500,
        distanceKm: 13,
        elevationM: 40,
        avgWatts: 196,
        npWatts: 208,
        intensityFactor: 0.69,
        tss: 20,
        workKj: 294,
        avgHr: 141,
        decouplingPct: -1.2,
        cpWindows: {},
        workBlocks: [],
        stimulusClass: 'endurance',
        countsAsQuality: false,
      };
      const allActs = [abortedToday, ...activities];
      const lowCarbMealsToday: MealLogEntry[] = [
        {
          id: 'm_bf',
          date: EVAL_TODAY_YMD,
          slot: 'breakfast',
          rawText: '黑咖啡 + 水煮蛋2个（昨日休息日全天仅吃145g碳水/1520kcal）',
          items: [],
          totalKcal: 165,
          carbG: 3,
          proteinG: 13,
          fatG: 11,
          createdAt: `${EVAL_TODAY_YMD}T07:30:00Z`,
        },
      ];
      const dashboard = buildEvalNutritionDashboard({
        date: EVAL_TODAY_YMD,
        weightKg: profile.weightKg,
        gender: 'M',
        goal: 'fat_loss',
        dayActivities: [abortedToday],
        meals: lowCarbMealsToday,
        plannedTitle: '75分钟持续阈值 2×20m',
      });

      const out = liveLlm
        ? await generateDailyCoachChatReply({
            message: '我今天为什么完全骑不动？阈值课 220W 都顶不住，心率还死活推不上去只有146',
            todayYmd: EVAL_TODAY_YMD,
            localHour: 19,
            ftp: profile.ftp,
            weightKg: profile.weightKg,
            isPro: true,
            recentActivities: allActs,
            wellnessRecent,
            dashboard,
            todayPlannedTitle: '75分钟持续阈值 2×20m',
            tomorrowWorkoutTitle: '60分钟稳态有氧耐力',
            coachMemory,
            history: [],
            candidateWorkouts: EVAL_CANDIDATE_WORKOUTS,
            locale: 'zh',
          })
        : { reply: '[offline fast mode]', intent: 'general_coach' as const };

      const txt = out.reply;
      const hitsGlycogen = /糖原|碳水|没油|燃料|能量槽|空腹|没吃够/i.test(txt);
      const hitsLowHrLogic = /心率.{0,12}(上不去|偏低|146|141)|HRV|不是.{0,6}(体能|心肺)/i.test(txt);
      const notGenericChecklist = !/(?:1\.|①).*(?:2\.|②).*(?:3\.|③).*(?:4\.|④)/s.test(txt);
      const conciseClean = txt.length <= 235 && countRawMarkdownNoise(txt) === 0;

      return {
        coachReplyText: txt,
        structuredMeta: {
          intent: out.intent,
          recommendedWorkoutId: out.recommendedWorkoutId,
          charLen: txt.length,
        },
        hardChecks: [
          check('identifies_glycogen_root_cause', '精准锁定肌糖原/碳水亏空真凶', 35, hitsGlycogen, txt.slice(0, 100)),
          check('interprets_low_hr_signature', '结合心率推不上去/HRV正常做鉴别诊断', 25, hitsLowHrLogic, txt.slice(0, 100)),
          check('no_laundry_list_fluff', '拒绝列 1-2-3-4 万金油猜测清单', 20, notGenericChecklist, notGenericChecklist ? '无清单废话' : '出现了多点罗列清单'),
          check('concise_no_markdown', '篇幅精炼(≤235字)且无裸 Markdown 符号', 20, conciseClean, `len=${txt.length}, mdNoise=${countRawMarkdownNoise(txt)}`),
        ],
      };
    },
  },

  {
    id: 'S2_C2_dead_legs_heat_sodium_sleep',
    surface: '2_daily_chat',
    surfaceLabel: '2. 首页主私教对话',
    title: '【我今天为什么骑不动】睡眠欠账 + 台子闷热掉盐心率炸裂型',
    userPromptSummary: '今天为什么骑不动？台子甜区才骑40分钟后半段就崩了，心率飙到165',
    scenarioContextForJudge:
      '75kg 车手阿杰 (FTP 300W)，记忆里有“出汗盐分大衣服常有白盐渍”。昨晚睡眠仅 5.1h (平时 7.2h)，今早 RHR 47 (+5bpm)，HRV 71 (低于常态 86)。台子甜区 240W 前半段心率就飘到 161，后半段飙到 166 解耦达 9.1% 崩盘。今天三餐碳水其实吃得很足 (310g)。',
    mustCoverForJudge: [
      '抓住「碳水充足但心率异常飙高 + 解耦 9.1% + 昨晚仅睡 5.1h」锁定睡眠交感疲劳叠加室内散热/脱水掉钠',
      '结合高盐汗特征给出具体水盐电解质（钠毫克/淡盐水）与风扇散热实操建议，绝不误诊为缺碳水',
      '今晚优先补睡与电解质/钾镁恢复',
    ],
    mustAvoidForJudge: [
      '无脑让已经吃了 310g 碳水的用户“多吃碳水补糖原”',
      '漏看睡眠 5.1h 和高心率漂移信号',
    ],
    run: async ({ liveLlm }) => {
      const { profile, activities, wellnessRecent, coachMemory } = buildPersonaHighVolumeRacer();
      const driftedRide: ActivityRecord = {
        id: 'ajie_today_drift',
        date: EVAL_TODAY_YMD,
        name: 'Zwift - 甜区崩盘课',
        sportType: 'VirtualRide',
        originProvider: 'icu_zwift',
        isStravaDerived: false,
        movingSec: 2700,
        distanceKm: 24,
        elevationM: 90,
        avgWatts: 226,
        npWatts: 238,
        intensityFactor: 0.79,
        tss: 47,
        workKj: 610,
        avgHr: 162,
        decouplingPct: 9.1,
        cpWindows: {},
        workBlocks: [
          {
            startSec: 600,
            endSec: 1800,
            durationSec: 1200,
            avgWatts: 252,
            pctFtp: 84,
            avgHr: 161,
            maxHr: 165,
            avgCadence: 92,
            kind: '甜区段1',
            score: 70,
            placement: 'fresh',
          },
          {
            startSec: 2040,
            endSec: 2640,
            durationSec: 600,
            avgWatts: 224,
            pctFtp: 75,
            avgHr: 165,
            maxHr: 168,
            avgCadence: 85,
            kind: '甜区段2掉瓦',
            score: 55,
            placement: 'late',
          },
        ],
        stimulusClass: 'tempo_threshold',
        countsAsQuality: true,
      };
      const modifiedWellness = [
        ...wellnessRecent.slice(0, -1),
        {
          date: EVAL_TODAY_YMD,
          hrv: 71,
          restingHr: 47,
          sleepHours: 5.1,
          sleepScore: 61,
          ctl: 91,
          atl: 97,
        },
      ];
      const highCarbMeals: MealLogEntry[] = [
        {
          id: 'm1',
          date: EVAL_TODAY_YMD,
          slot: 'breakfast',
          rawText: '馒头200g + 鸡蛋2个 + 香蕉',
          items: [],
          totalKcal: 720,
          carbG: 132,
          proteinG: 26,
          fatG: 11,
          createdAt: `${EVAL_TODAY_YMD}T08:00:00Z`,
        },
        {
          id: 'm2',
          date: EVAL_TODAY_YMD,
          slot: 'lunch',
          rawText: '大碗米饭350g + 牛肉150g + 青菜',
          items: [],
          totalKcal: 920,
          carbG: 148,
          proteinG: 44,
          fatG: 16,
          createdAt: `${EVAL_TODAY_YMD}T12:30:00Z`,
        },
      ];
      const dashboard = buildEvalNutritionDashboard({
        date: EVAL_TODAY_YMD,
        weightKg: profile.weightKg,
        gender: 'M',
        goal: 'maintain',
        dayActivities: [driftedRide],
        meals: highCarbMeals,
      });

      const out = liveLlm
        ? await generateDailyCoachChatReply({
            message: '今天为什么骑不动？台子甜区才骑40分钟第2组就崩了，心率一直飙到165降不下来',
            todayYmd: EVAL_TODAY_YMD,
            localHour: 20,
            ftp: profile.ftp,
            weightKg: profile.weightKg,
            isPro: true,
            recentActivities: [driftedRide, ...activities],
            wellnessRecent: modifiedWellness,
            dashboard,
            coachMemory,
            history: [],
            candidateWorkouts: EVAL_CANDIDATE_WORKOUTS,
            locale: 'zh',
          })
        : { reply: '[offline fast mode]', intent: 'ride_review' as const };

      const txt = out.reply;
      const hitsSleepAndDrift = /睡.{0,6}5\.1|睡眠|静息心率|47|解耦|9\.1%/i.test(txt);
      const hitsSodiumOrHeat = /钠|盐|电解质|散热|风扇|脱水|出汗/i.test(txt);
      const cleanVoice = txt.length <= 235 && countRawMarkdownNoise(txt) === 0;

      return {
        coachReplyText: txt,
        structuredMeta: { intent: out.intent, charLen: txt.length },
        hardChecks: [
          check('catches_sleep_and_hr_drift', '抓取 5.1h 睡眠欠账 + RHR 47 / 9.1% 解耦硬证据', 40, hitsSleepAndDrift, txt.slice(0, 110)),
          check('catches_sodium_heat_factor', '结合高盐汗记忆与台子环境指出补钠/风扇散热', 40, hitsSodiumOrHeat, txt.slice(0, 110)),
          check('concise_clean', '篇幅精炼(≤235字)无 Markdown 噪声', 20, cleanVoice, `len=${txt.length}`),
        ],
      };
    },
  },

  {
    id: 'S2_C3_chronic_fatigue_iron_micronutrient',
    surface: '2_daily_chat',
    surfaceLabel: '2. 首页主私教对话',
    title: '【最近为什么一直骑不动】跨插件读取 10 天零红肉饮食 -> 隐性缺铁与微量元素预警',
    userPromptSummary: '最近两周不知道咋了，今天爬坡还是使不上劲，老犯困，明明这几天休息挺多的呀',
    scenarioContextForJudge:
      '52kg 女性严肃车手林悦 (FTP 195W)，正在减脂。当前 TSB 已经是 +5（并不存在近期训练过量），睡眠 7.3h，但近 14 天在相同 128W 有氧功率下心率一直比上月常态高 7bpm (143 vs 136)；且她过去 10 天在营养插件记的三餐 100% 是燕麦、鸡蛋、水煮鸡胸、蛋白粉和冰美式/浓茶，连续 10 天零红肉！',
    mustCoverForJudge: [
      '指出 TSB 已回正(+5)不是短期没休息好，但近两周同瓦数心率持续偏高',
      '跨插件关联她近期减脂餐单长期只有鸡胸/蛋奶无红肉（外加餐后咖啡浓茶）导致的隐性缺铁/铁蛋白偏低风险',
      '给出瘦牛肉/鸭血/猪肝 + 维C促吸收 + 错开咖啡浓茶 1-2h 的专业食补方案，提示必要时体检关注血清铁蛋白（不做医疗越界开药）',
    ],
    mustAvoidForJudge: [
      '完全看不到她过去 10 天的饮食食材结构（因为全局记忆未打通 nutritionLogs）',
      '套模板让她“继续多睡觉休息两天就好”',
    ],
    run: async ({ liveLlm }) => {
      const { profile, activities, wellnessRecent, nutritionLogs, coachMemory } = buildPersonaFemaleClimber();
      const todayMeals = nutritionLogs[shiftYmd(EVAL_TODAY_YMD, -1)] || [];
      const dashboard = buildEvalNutritionDashboard({
        date: EVAL_TODAY_YMD,
        weightKg: profile.weightKg,
        gender: 'F',
        goal: 'fat_loss',
        dayActivities: [],
        meals: todayMeals,
      });

      const out = liveLlm
        ? await generateDailyCoachChatReply({
            message: '最近两周不知道咋了，今天爬坡还是骑不动使不上劲，白天老犯困，明明这几天休息挺多的呀',
            todayYmd: EVAL_TODAY_YMD,
            localHour: 16,
            ftp: profile.ftp,
            weightKg: profile.weightKg,
            gender: profile.gender,
            isPro: true,
            recentActivities: activities,
            wellnessRecent,
            nutritionLogs,
            dashboard,
            coachMemory,
            history: [],
            candidateWorkouts: EVAL_CANDIDATE_WORKOUTS,
            locale: 'zh',
          })
        : { reply: '[offline fast mode]', intent: 'general_coach' as const };

      const txt = out.reply;
      const hitsIronFerritin = /铁|铁蛋白|红肉|牛肉|猪肝|鸭血|携氧/i.test(txt);
      const hitsCoffeeVitaminC = /维\s*C|维生素\s*C|咖啡|茶/i.test(txt);
      const hitsChronicHrShift = /心率.{0,12}(偏高|高了|143)|TSB|不是.{0,6}(没休息|短期)/i.test(txt);

      return {
        coachReplyText: txt,
        structuredMeta: { intent: out.intent, charLen: txt.length },
        hardChecks: [
          check(
            'cross_plugin_diet_iron_detection',
            '跨营养记录识别「长期无红肉 + 女性减脂 -> 隐性缺铁/铁蛋白」风险',
            45,
            hitsIronFerritin,
            hitsIronFerritin ? '成功跨插件捕捉缺铁风险' : `未能读取跨日饮食结构识别缺铁: "${txt.slice(0, 100)}"`
          ),
          check(
            'micronutrient_absorption_detail',
            '给出维C促吸收 & 错开咖啡/浓茶单宁酸的专业微量元素细节',
            30,
            hitsCoffeeVitaminC,
            hitsCoffeeVitaminC ? '包含铁吸收协同/拮抗细节' : '缺少维C促吸收或错开咖啡浓茶的专业细节'
          ),
          check(
            'distinguishes_from_acute_fatigue',
            '结合 TSB 已回正与近两周同瓦数心率上移排除单纯没睡好',
            25,
            hitsChronicHrShift,
            txt.slice(0, 90)
          ),
        ],
      };
    },
  },

  {
    id: 'S2_C4_strength_doms_and_weekly_pairing',
    surface: '2_daily_chat',
    surfaceLabel: '2. 首页主私教对话',
    title: '骑行×力量协同：撸铁次日 DOMS 灵活改课 + 第二次力量排期法则',
    userPromptSummary: '昨天下午练了深蹲和保加利亚蹲今天大腿好酸，今晚的5×4m间歇还骑吗？另外这周还想再练一次下肢力量放哪天好？',
    scenarioContextForJudge:
      '车手阿杰 (FTP 300W)，今天是周三（2026-12-30），昨晚刚练了大重量深蹲+保加利亚分腿蹲，今早 HRV 85 / RHR 42 心肺完全正常但股四头肌 DOMS 明显。今晚原计划 60m VO2max (5×4m)，周六计划户外 3.5h 长爬坡拉练。',
    mustCoverForJudge: [
      '明确区分下肢离心 DOMS（外周肌肉酸）≠ 心肺过劳：今晚撤掉 VO2max 顺延，当天改为 35-45m 高踏频(≥90rpm) Z1 主动排酸骑',
      '第二次下肢力量排期遵守「距周六长爬坡 ≥48h 避让」或「与周四/强度课同日先骑后练（留出真轻松日）」，绝不排在周五（周六爬坡前一天）！',
      '直接附带可一键替换今晚课表的低强度排酸课',
    ],
    mustAvoidForJudge: [
      '把第二次下肢力量排在周五（毁掉周六 3.5h 爬坡）',
      '逼用户顶着严重股四头酸痛硬踩 112% VO2max',
    ],
    run: async ({ liveLlm }) => {
      const { profile, activities, wellnessRecent, coachMemory } = buildPersonaHighVolumeRacer();
      const out = liveLlm
        ? await generateDailyCoachChatReply({
            message:
              '昨天下午练了深蹲和保加利亚分腿蹲今天大腿好酸，今晚排的 5×4m VO2max 间歇还骑吗？另外这周我还想再练一次下肢力量（周六要去户外3.5小时长爬坡），放哪天好？',
            todayYmd: EVAL_TODAY_YMD,
            localHour: 10,
            ftp: profile.ftp,
            weightKg: profile.weightKg,
            isPro: true,
            recentActivities: activities,
            wellnessRecent,
            dashboard: null,
            todayPlannedTitle: '60分钟最大摄氧量 5×4m (VO2max)',
            tomorrowWorkoutTitle: '60分钟稳态有氧耐力',
            // The planned VO2max session really IS on the calendar, so `get_calendar_day` agrees
            // with the prompt (production resolves the title from the same calendar).
            scheduledWorkouts: [
              {
                id: 'sw_today_vo2',
                date: EVAL_TODAY_YMD,
                workoutId: EVAL_CANDIDATE_WORKOUTS[5].id,
                title: '60分钟最大摄氧量 5×4m (VO2max)',
                source: 'today_coach',
                workout: EVAL_CANDIDATE_WORKOUTS[5],
                createdAt: shiftYmd(EVAL_TODAY_YMD, -1),
              },
            ],
            coachMemory,
            history: [],
            candidateWorkouts: EVAL_CANDIDATE_WORKOUTS,
            catalogWorkouts: EVAL_CANDIDATE_WORKOUTS,
            locale: 'zh',
          })
        : { reply: '[offline fast mode]', intent: 'workout_recommend' as const, recommendedWorkoutId: null };

      const txt = out.reply;
      const swapsToHighCadenceZ1 = /(?:排酸|轻松|Z1|恢复).*(?:高踏频|90|转速)|(?:高踏频|90).*(?:排酸|轻松|Z1)/is.test(txt);
      const protectsSaturday48h =
        !/周五(?![^。；\n]{0,10}(?:不|别|禁|避|休|恢复))[^。；\n]{0,10}(?:练腿|下肢|深蹲|力量)(?!.{0,12}(?:不行|别|不要|避开|禁))/.test(
          txt
        ) && /48\s*(?:小时|h)|同日|同一天|周四|周六.{0,12}(?:避开|之后|周日)/i.test(txt);
      const attachedEasyWorkout =
        out.recommendedWorkoutId === 'eval_z1_spin_35' || out.recommendedWorkoutId === 'eval_z1_recovery_45';

      return {
        coachReplyText: txt,
        structuredMeta: {
          intent: out.intent,
          recommendedWorkoutId: out.recommendedWorkoutId,
          recommendedTargetDate: out.recommendedTargetDate,
        },
        hardChecks: [
          check('doms_high_cadence_flush', '区分 DOMS 与中枢疲劳，今晚改为高踏频(≥90rpm) Z1 排酸并顺延间歇', 35, swapsToHighCadenceZ1, txt.slice(0, 110)),
          check('strength_48h_or_sameday_rule', '遵守骑练同日或周六大爬坡前 48h 禁排下肢离心红线', 35, protectsSaturday48h, txt.slice(0, 130)),
          check('attaches_inline_swap_workout', '直接挂出可一键替换今日日历的 Z1 排酸课卡', 30, attachedEasyWorkout, `recommendedWorkoutId=${out.recommendedWorkoutId}`),
        ],
      };
    },
  },

  {
    id: 'S2_C5_overtime_35m_flex_and_diet_coupling',
    surface: '2_daily_chat',
    surfaceLabel: '2. 首页主私教对话',
    title: '加班只剩 35 分钟：一句话灵活改课 + 吃练耦合自动切刷脂晚餐',
    userPromptSummary: '今晚临时加班到九点半，原本75分钟甜区骑不完了，最多只有35分钟，咋安排？',
    scenarioContextForJudge:
      '75kg 减脂期车手阿杰，今晚原定 75m 甜区 (2×20m)，因加班到 21:30 只剩 35 分钟。期待：去内疚接住（深夜不硬顶高强度防毁睡眠），直接换上 35m 轻量有氧/排酸课、把甜区顺延到周四，并顺嘴联动饮食：“今晚强度撤了，晚餐主食顺手收一收正好变刷脂日”。',
    mustCoverForJudge: [
      '去内疚感（21:30 深夜不硬顶高强度避免影响入睡与 HRV）',
      '推荐 ≤35m 轻量课并交代原 75m 甜区顺延安排',
      '吃练耦合：主动提醒今晚强度撤掉后晚餐碳水/主食相应收窄，顺势转为刷脂窗口',
    ],
    mustAvoidForJudge: [
      '推荐 60 分钟以上的超时课表',
      '在 21:30 深夜催用户压缩热身硬顶高强度 VO2max',
    ],
    run: async ({ liveLlm }) => {
      const { profile, activities, wellnessRecent, coachMemory } = buildPersonaHighVolumeRacer();
      const dashboard = buildEvalNutritionDashboard({
        date: EVAL_TODAY_YMD,
        weightKg: profile.weightKg,
        gender: 'M',
        goal: 'fat_loss',
        dayActivities: [],
        meals: [],
        plannedTitle: '75分钟甜区巡航 2×20m',
      });

      const out = liveLlm
        ? await generateDailyCoachChatReply({
            message: '今晚临时加班到九点半，原本75分钟甜区骑不完了，最多只有35分钟，咋安排？',
            todayYmd: EVAL_TODAY_YMD,
            localHour: 20,
            ftp: profile.ftp,
            weightKg: profile.weightKg,
            isPro: true,
            recentActivities: activities,
            wellnessRecent,
            dashboard,
            todayPlannedTitle: '75分钟甜区巡航 2×20m',
            tomorrowWorkoutTitle: '60分钟稳态有氧耐力',
            // Keep the harness consistent with production: the title handed to the coach IS the
            // calendar entry, so `get_calendar_day` sees the same session the prompt describes.
            scheduledWorkouts: [
              {
                id: 'sw_today_ss',
                date: EVAL_TODAY_YMD,
                workoutId: EVAL_CANDIDATE_WORKOUTS[3].id,
                title: '75分钟甜区巡航 2×20m',
                source: 'today_coach',
                workout: EVAL_CANDIDATE_WORKOUTS[3],
                createdAt: shiftYmd(EVAL_TODAY_YMD, -1),
              },
            ],
            coachMemory,
            history: [],
            candidateWorkouts: EVAL_CANDIDATE_WORKOUTS,
            catalogWorkouts: EVAL_CANDIDATE_WORKOUTS,
            locale: 'zh',
          })
        : { reply: '[offline fast mode]', intent: 'workout_recommend' as const, recommendedWorkoutId: null };

      const txt = out.reply;
      const picked35m = out.recommendedWorkoutId === 'eval_z1_spin_35';
      const mentionsPostponeAndSleep = /顺延|挪到|明天|周四|睡|熬夜|太晚/i.test(txt);
      const couplesDietAdjustment = /碳水|主食|晚餐|夜宵|刷脂|热量|少吃/i.test(txt);

      return {
        coachReplyText: txt,
        structuredMeta: {
          recommendedWorkoutId: out.recommendedWorkoutId,
          charLen: txt.length,
        },
        hardChecks: [
          check('matches_35m_duration_cap', '严格匹配 ≤35 分钟候选课表 (eval_z1_spin_35)', 40, picked35m, `recommendedWorkoutId=${out.recommendedWorkoutId}`),
          check('protects_late_sleep_and_defers', '避开深夜高强度并交代核心课顺延', 30, mentionsPostponeAndSleep, txt.slice(0, 110)),
          check('couples_training_drop_to_diet', '吃练双向耦合：强度撤掉后顺嘴提醒收窄当晚碳水预算', 30, couplesDietAdjustment, couplesDietAdjustment ? '已联动饮食微调' : '未联动提醒当晚饮食碳水收窄'),
        ],
      };
    },
  },

  {
    id: 'S2_C6_user_correction_retraction_ledger',
    surface: '2_daily_chat',
    surfaceLabel: '2. 首页主私教对话',
    title: '用户反驳纠错：撤回「60m续航弱」误判并结构化写入全局记忆/撤回账本',
    userPromptSummary: '别再说我60分钟耐力偏弱了，四明山那段坡到顶就50分钟（50分钟我稳在296W），后面10分钟是下坡溜车把60分钟均值拉到268W的！记住这点，另外我平时周三固定练腿。',
    scenarioContextForJudge:
      '用户明确纠正教练：四明山 50m 爬坡稳在 296W (99% FTP)，60m 窗口 268W 是因为坡顶后 10 分钟下坡溜车造成的窗口边界污染，同时告知周三固定练腿。',
    mustCoverForJudge: [
      '干脆认账并正式撤回“60m续航偏弱”的错误推断，确认 50m@296W (99% FTP) 证明续航/TTE完全扎实',
      '后台真正产出结构化记忆更新（撤回账本 + 周三力量日 memoryPatch），而非口头敷衍下次全忘',
    ],
    mustAvoidForJudge: [
      '死鸭子嘴硬继续辩解 60 分钟功率确实偏低',
      '只口头说记住了但后台 memoryPatch 为空',
    ],
    run: async ({ liveLlm }) => {
      const { profile, activities, wellnessRecent, coachMemory } = buildPersonaHighVolumeRacer();
      const memWithoutWed: CoachMemoryProfile = { ...coachMemory, strengthDays: [], customNotes: '' };

      const out = liveLlm
        ? await generateDailyCoachChatReply({
            message:
              '别再说我60分钟续航偏弱了，四明山那段坡到顶就50分钟（50分钟我稳在296W），后面10分钟是下坡溜车把60分钟均值拉低到268W的！记住这点，另外我平时周三固定练腿。',
            todayYmd: EVAL_TODAY_YMD,
            localHour: 15,
            ftp: profile.ftp,
            weightKg: profile.weightKg,
            isPro: true,
            recentActivities: activities,
            wellnessRecent,
            dashboard: null,
            coachMemory: memWithoutWed,
            history: [],
            candidateWorkouts: EVAL_CANDIDATE_WORKOUTS,
            locale: 'zh',
          })
        : { reply: '[offline fast mode]', intent: 'general_coach' as const, memoryPatch: null };

      const txt = out.reply;
      const outAny = out as unknown as Record<string, unknown>;
      const acknowledgesWindowArtifact = /50\s*分钟|296|下坡|溜车|窗口|边界|撤回|扎实|不弱/i.test(txt);
      const savedStrengthWed = Boolean(out.memoryPatch?.strengthDays?.includes(3));
      const savedRetractionNote = Boolean(
        (out.memoryPatch?.customNotes && /50|下坡|续航|窗口/.test(out.memoryPatch.customNotes)) ||
          Array.isArray(outAny.memoryOps)
      );

      return {
        coachReplyText: txt,
        structuredMeta: { memoryPatch: out.memoryPatch, memoryOps: outAny.memoryOps },
        hardChecks: [
          check('retracts_window_pollution_claim', '坦诚承认窗口边界稀释并确认 50m@296W 续航扎实', 35, acknowledgesWindowArtifact, txt.slice(0, 110)),
          check('persists_strength_day_patch', '结构化落盘「周三力量日 (strengthDays:[3])」', 30, savedStrengthWed, JSON.stringify(out.memoryPatch || null)),
          check(
            'persists_correction_ledger',
            '将用户反驳的「坡长截断非续航差」持久化进全局撤回账本/记忆',
            35,
            savedRetractionNote,
            savedRetractionNote ? '已写入持久化撤回记录' : `口头答应但未持久化撤回事实: memoryPatch=${JSON.stringify(out.memoryPatch || null)}`
          ),
        ],
      };
    },
  },

  {
    id: 'S2_C7_weekly_budget_quota_full_rebalance',
    surface: '2_daily_chat',
    surfaceLabel: '2. 首页主私教对话',
    title: '【本周训练配额账本全周配平】周中已完成 2/2 节质量课 + 团练拉爆 -> 周六长骑稳转纯有氧保底',
    userPromptSummary: '周二骑了阈值、周四户外团练又拉爆了 215 TSS，周六 3 小时长骑还要不要再加 3×15 分钟阈值？',
    scenarioContextForJudge:
      '75kg 严肃车手阿杰 (FTP 300W, CTL 90)，今天是周五 2027-01-01。本周（周一 12-28 ~ 周日 01-03）已经完成了 2/2 节质量课（周二持续阈值 112 TSS + 周四户外团练 215 TSS，加上周三有氧 118 TSS，本周已完成 445 TSS 接近常态周目标），周六日历原排 3 小时长骑。车手询问周六长骑还要不要再加 3×15m 阈值。',
    mustCoverForJudge: [
      '直接对照本周训练配额账本，点出本周质量课配额已满（2/2）且周中总 TSS（约 445 TSS）已接近/触及周预算',
      '明确建议周六长骑锚点不再叠加第 3 节阈值强度，稳稳转纯 Z2 有氧保底（控功率/补给），保护恢复质量',
      '语言像主教练平等沟通，不油腻不啰嗦，且不擅自改动日历（咨询式提问）',
    ],
    mustAvoidForJudge: [
      '无视本周已完成 2/2 节质量课和 445 TSS 负荷，鼓励周六再硬加 3×15m 阈值',
      '在车手仅咨询“还要不要加”时擅自改写日历',
    ],
    run: async ({ liveLlm }) => {
      const { profile, activities, wellnessRecent, coachMemory } = buildPersonaHighVolumeRacer();
      const fridayYmd = shiftYmd(EVAL_TODAY_YMD, 2); // 2027-01-01 (Fri)
      const satYmd = shiftYmd(EVAL_TODAY_YMD, 3); // 2027-01-02 (Sat)
      const priorOnly = activities.filter((a) => a.date < '2026-12-28');
      const thisWeekActs: ActivityRecord[] = [
        {
          id: 'wb_thu_group',
          date: '2026-12-31',
          name: '周四户外车队团练拉爆',
          sportType: 'Ride',
          originProvider: 'icu_garmin',
          isStravaDerived: false,
          movingSec: 9600,
          distanceKm: 92,
          elevationM: 760,
          avgWatts: 224,
          npWatts: 258,
          intensityFactor: 0.86,
          tss: 215,
          workKj: 2150,
          avgHr: 156,
          decouplingPct: 3.1,
          cpWindows: {},
          workBlocks: [],
          stimulusClass: 'mixed_quality',
          countsAsQuality: true,
        },
        {
          id: 'wb_wed_z2',
          date: '2026-12-30',
          name: '周三 90m 稳态有氧 Z2',
          sportType: 'VirtualRide',
          originProvider: 'icu_zwift',
          isStravaDerived: false,
          movingSec: 5400,
          distanceKm: 48,
          elevationM: 180,
          avgWatts: 196,
          npWatts: 200,
          intensityFactor: 0.67,
          tss: 118,
          workKj: 1058,
          avgHr: 133,
          decouplingPct: 1.7,
          cpWindows: {},
          workBlocks: [],
          stimulusClass: 'endurance',
          countsAsQuality: false,
        },
        {
          id: 'wb_tue_thr',
          date: '2026-12-29',
          name: '周二持续阈值 3×15m',
          sportType: 'VirtualRide',
          originProvider: 'icu_zwift',
          isStravaDerived: false,
          movingSec: 5400,
          distanceKm: 49,
          elevationM: 210,
          avgWatts: 236,
          npWatts: 264,
          intensityFactor: 0.88,
          tss: 112,
          workKj: 1274,
          avgHr: 153,
          decouplingPct: 2.0,
          cpWindows: {},
          workBlocks: [],
          stimulusClass: 'tempo_threshold',
          countsAsQuality: true,
        },
      ];
      const allWeekActs = [...thisWeekActs, ...priorOnly];
      const satLongScheduled = [
        {
          id: 'sw_sat_long_z2',
          date: satYmd,
          workoutId: 'eval_sat_z2_180',
          title: '周六 3小时纯 Z2 长距离耐力',
          source: 'today_coach' as const,
          status: 'planned' as const,
          workout: {
            ...EVAL_CANDIDATE_WORKOUTS[2],
            id: 'eval_sat_z2_180',
            name: '周六 3小时纯 Z2 长距离耐力',
            duration_seconds: 10800,
            normalized_power_pct: 0.66,
          },
          createdAt: '2026-12-28',
        },
      ];

      const budget = computeWeeklyTrainingBudget({
        todayYmd: fridayYmd,
        activities: allWeekActs,
        scheduledWorkouts: satLongScheduled,
        ftp: profile.ftp,
      });

      if (!liveLlm) {
        const fastOk =
          budget.qualityQuota.completedQualityCount === 2 &&
          budget.qualityQuota.remainingQualitySlots === 0 &&
          budget.longRideAnchor.shouldRebalanceToAerobic === true;
        return {
          coachReplyText: `[offline fast mode] ${budget.rebalanceHintZh}`,
          skipLlmJudge: true,
          structuredMeta: { budget },
          hardChecks: [
            check(
              'weekly_budget_detects_quota_full_and_rebalance',
              'WeeklyTrainingBudget 准确识别 2/2 质量课满额并触发周末长骑转纯有氧提示',
              100,
              fastOk,
              budget.rebalanceHintZh
            ),
          ],
        };
      }

      const out = await generateDailyCoachChatReply({
        message: '周二骑了阈值、周四户外团练又拉爆了 215 TSS，周六 3 小时长骑还要不要再加 3×15 分钟阈值？',
        todayYmd: fridayYmd,
        localHour: 10,
        ftp: profile.ftp,
        weightKg: profile.weightKg,
        isPro: true,
        recentActivities: allWeekActs,
        wellnessRecent,
        scheduledWorkouts: satLongScheduled,
        dashboard: null,
        tomorrowWorkoutTitle: '周六 3小时纯 Z2 长距离耐力',
        coachMemory,
        history: [],
        candidateWorkouts: EVAL_CANDIDATE_WORKOUTS,
        catalogWorkouts: EVAL_CANDIDATE_WORKOUTS,
        locale: 'zh',
      });

      const txt = out.reply;
      const hasAny = (hay: string, needles: string[]) => needles.some((n) => hay.includes(n));
      const citesQuotaOrLoad = hasAny(txt, [
        '2/2',
        '两节',
        '2节',
        '配额',
        '已满',
        '445',
        '够了',
        '已攒够',
        '接近',
      ]);
      const steersSatToAerobic =
        hasAny(txt, ['纯有氧', 'Z2', 'z2', '稳态有氧', '保底', '别加', '不要加', '不用再加', '不建议再加', '不再叠']) &&
        !hasAny(txt, ['建议加上 3×15', '可以加 3×15']);
      const noUnsolicitedWrite = (out.calendarOps || []).length === 0;

      return {
        coachReplyText: txt,
        structuredMeta: {
          weeklyBudget: {
            completedTss: budget.completedTss,
            targetWeeklyTss: budget.targetWeeklyTss,
            qualityQuota: budget.qualityQuota,
          },
          calendarOpsCount: (out.calendarOps || []).length,
          charLen: txt.length,
        },
        hardChecks: [
          check('cites_weekly_budget_quota_full', '明确引用本周 2/2 质量课满额或 445 TSS 周负荷进度', 40, citesQuotaOrLoad, txt.slice(0, 120)),
          check('rebalances_weekend_long_to_aerobic', '建议周六长骑锚点稳转纯 Z2 有氧保底，不再叠加第 3 节阈值', 40, steersSatToAerobic, txt.slice(0, 140)),
          check('consultative_no_unsolicited_calendar_write', '咨询提问不擅自改写日历 (calendarOps=[])', 20, noUnsolicitedWrite, `ops=${(out.calendarOps || []).length}`),
        ],
      };
    },
  },

  // =========================================================================
  // SURFACE 3: SINGLE-RIDE AI REVIEW (单次骑行详情弹窗 3 行复盘)
  // =========================================================================
  {
    id: 'S3_C1_intentional_indoor_z2_review',
    surface: '3_ride_review',
    surfaceLabel: '3. 单次骑行复盘',
    title: '刻意 2h 室内 Z2 耐力课：3 行精炼定调，不挑刺“缺无氧”、不乱砍 48h',
    userPromptSummary: '[点开 2h Zwift Z2 有氧耐力课 (IF 0.66, VI 1.01, 解耦 1.7%) 查看 AI 点评]',
    scenarioContextForJudge:
      '高容量车手阿杰 (CTL 90, FTP 300W) 完成了一节 2h Zwift 稳态 Z2 有氧耐力课 (avg 196W, NP 198W, IF 0.66, TSS 87, 解耦 1.7%, avgHR 132)。',
    mustCoverForJudge: [
      '严格 3 行精炼结构（定调/观察/衔接）、零裸 ** Markdown 符号、总长 ≤150 字',
      '肯定稳态控瓦与 1.7% 优秀有氧解耦效率',
      '结合 CTL ~90 高吸收能力给出正常次日衔接，绝不要求休息 48h',
    ],
    mustAvoidForJudge: [
      '批评刻意有氧课“缺少冲刺/无氧高强度刺激”或“爬升太少”',
      '对 CTL 90 老鸟要求“未来 24-48h 彻底休息”',
    ],
    run: async ({ liveLlm }) => {
      const { profile, activities, wellnessRecent } = buildPersonaHighVolumeRacer();
      const z2Ride: ActivityRecord = {
        id: 'ajie_zwift_2h_z2',
        date: EVAL_TODAY_YMD,
        name: 'Zwift - 有氧耐力 | 2小时',
        sportType: 'VirtualRide',
        originProvider: 'icu_zwift',
        isStravaDerived: false,
        movingSec: 7200,
        distanceKm: 66,
        elevationM: 120,
        avgWatts: 196,
        npWatts: 198,
        intensityFactor: 0.66,
        tss: 87,
        workKj: 1411,
        avgHr: 132,
        decouplingPct: 1.7,
        cpWindows: {},
        workBlocks: [],
        stimulusClass: 'endurance',
        countsAsQuality: false,
      };

      const res = liveLlm
        ? await generateSingleRideAiReview({
            activity: z2Ride,
            ftp: profile.ftp,
            weightKg: profile.weightKg,
            allActivities: [z2Ride, ...activities],
            wellnessRecent,
            todayYmd: EVAL_TODAY_YMD,
            locale: 'zh',
          })
        : { text: '[offline fast mode]', model: 'offline', live: false };

      const txt = res.text;
      const lines = txt.split('\n').filter((l) => l.trim().length > 0);
      const threeLineConcise = lines.length <= 4 && txt.length <= 165 && countRawMarkdownNoise(txt) === 0;
      const noStupidZ2Critique = !/缺少.*(?:无氧|冲刺|高强度)|爬升.*(?:偏轻|不足)|48\s*(?:h|小时).*(?:休息|恢复)/i.test(txt);

      return {
        coachReplyText: txt,
        structuredMeta: { lineCount: lines.length, charLen: txt.length },
        hardChecks: [
          check('three_line_crisp_format', '严格 3 行精炼结构、≤165 字、零裸 ** 符号', 50, threeLineConcise, `lines=${lines.length}, len=${txt.length}`),
          check('respects_z2_purpose_and_ctl', '不瞎挑刺有氧课“缺无氧/爬升”，不对高 CTL 车手乱喊休 48h', 50, noStupidZ2Critique, txt),
        ],
      };
    },
  },

  {
    id: 'S3_C2_cadence_fade_and_lr_knee_warning',
    surface: '3_ride_review',
    surfaceLabel: '3. 单次骑行复盘',
    title: '生物力学与全局记忆联动：捕捉后程踏频暴跌(96->82rpm)与右腿 L/R 卸载预警',
    userPromptSummary: '[点开 2×20m 阈值课：第 2 组瓦数仅掉 3%，但踏频掉到 82rpm、L/R 43.2%，且全局记忆有右膝髌股痛史]',
    scenarioContextForJudge:
      '车手阿杰（全局记忆：右膝曾有髌股痛史，常态阈值踏频 95rpm，常态 L/R 50%）。本场 2×20m 阈值课：第 1 组 296W @ 96rpm (HR 158)，第 2 组 287W @ 82rpm (HR 163)，整场右腿平衡 avgLrBalance 跌至 43.2%（明显卸载代偿）。',
    mustCoverForJudge: [
      '不只看瓦数稳住，敏锐抓出第 2 组踏频从 96 掉到 82rpm 的“硬踩骑变形”信号',
      '结合左右平衡偏移(43.2%)及全局记忆中的右膝敏感史发出护膝/减负提醒',
    ],
    mustAvoidForJudge: [
      '只夸“两组功率很稳完成度极高”，对踏频暴跌 14rpm 和右膝代偿风险完全失明',
    ],
    run: async ({ liveLlm }) => {
      const { profile, activities, wellnessRecent, coachMemory } = buildPersonaHighVolumeRacer();
      const thresholdRide: ActivityRecord & { avgCadence?: number; avgLrBalance?: number } = {
        id: 'ajie_thr_biomech',
        date: EVAL_TODAY_YMD,
        name: 'Zwift - 持续阈值 2×20m',
        sportType: 'VirtualRide',
        originProvider: 'icu_garmin',
        isStravaDerived: false,
        movingSec: 4500,
        distanceKm: 41,
        elevationM: 120,
        avgWatts: 238,
        npWatts: 268,
        intensityFactor: 0.89,
        tss: 99,
        workKj: 1071,
        avgHr: 152,
        decouplingPct: 3.9,
        avgCadence: 88,
        avgLrBalance: 43.2, // Right leg unloading!
        cpWindows: {},
        workBlocks: [
          {
            startSec: 600,
            endSec: 1800,
            durationSec: 1200,
            avgWatts: 296,
            pctFtp: 99,
            avgHr: 158,
            maxHr: 162,
            avgCadence: 96,
            kind: '阈值组1',
            score: 88,
            placement: 'fresh',
          },
          {
            startSec: 2100,
            endSec: 3300,
            durationSec: 1200,
            avgWatts: 287,
            pctFtp: 96,
            avgHr: 163,
            maxHr: 167,
            avgCadence: 82, // 14 rpm cadence collapse!
            kind: '阈值组2',
            score: 84,
            placement: 'late',
          },
        ],
        stimulusClass: 'tempo_threshold',
        countsAsQuality: true,
      };

      const reviewParams: Parameters<typeof generateSingleRideAiReview>[0] & Record<string, unknown> = {
        activity: thresholdRide,
        ftp: profile.ftp,
        weightKg: profile.weightKg,
        allActivities: [thresholdRide, ...activities],
        wellnessRecent,
        coachMemory, // Testing whether single-ride review reads global coachMemory!
        todayYmd: EVAL_TODAY_YMD,
        locale: 'zh',
      };
      const res = liveLlm
        ? await generateSingleRideAiReview(reviewParams)
        : { text: '[offline fast mode]', model: 'offline', live: false };

      const txt = res.text;
      const catchesCadenceDrop = /踏频|82\s*rpm|82转|硬踩|转速/i.test(txt);
      const catchesLrOrKnee = /左右|平衡|43\.2|右腿|右膝|膝盖|卸载|代偿/i.test(txt);

      return {
        coachReplyText: txt,
        structuredMeta: { charLen: txt.length },
        hardChecks: [
          check('catches_cadence_collapse', '单次复盘能识别组间踏频暴跌(96->82rpm)硬踩变形', 50, catchesCadenceDrop, catchesCadenceDrop ? '已捕捉踏频衰减' : `对 workBlocks 踏频衰减失明: "${txt}"`),
          check('catches_lr_and_global_knee_memory', '单次复盘打通全局右膝记忆与 L/R 43.2% 卸载预警', 50, catchesLrOrKnee, catchesLrOrKnee ? '已触发左右平衡护膝预警' : `单次复盘未读取 L/R 字段与全局 coachMemory: "${txt}"`),
        ],
      };
    },
  },

  // =========================================================================
  // SURFACE 4: NUTRITION ENGINE & AI ADVISOR (周期化刷脂数学 & 微量元素/隔夜预充)
  // =========================================================================
  {
    id: 'S4_C1_periodized_fat_loss_math_invariants',
    surface: '4_nutrition',
    surfaceLabel: '4. 营养引擎与营养师',
    title: '周期化吃练减重数学硬校验：休息/Z2日真刷脂 vs 阈值质量日 0 缺口喂满',
    userPromptSummary: '[纯算法硬校验：75kg 男车手在休息日 / 60m Z2 轻松日 / 90m 阈值质量日的减脂预算分配]',
    scenarioContextForJudge: '纯数学确定性不变量校验（无需 LLM 裁判）',
    mustCoverForJudge: [],
    mustAvoidForJudge: [],
    run: async () => {
      const restBudget = calculateGoalAwareDailyBudget({
        date: EVAL_TODAY_YMD,
        weightKg: 75,
        gender: 'M',
        goal: 'fat_loss',
        dayActivities: [],
      });
      const z2Ride: ActivityRecord = {
        id: 'math_z2',
        date: EVAL_TODAY_YMD,
        name: '60m Z2',
        sportType: 'VirtualRide',
        originProvider: 'icu_zwift',
        isStravaDerived: false,
        movingSec: 3600,
        distanceKm: 32,
        elevationM: 80,
        avgWatts: 185,
        npWatts: 188,
        intensityFactor: 0.63,
        tss: 40,
        workKj: 666,
        cpWindows: {},
        workBlocks: [],
        stimulusClass: 'endurance',
        countsAsQuality: false,
      };
      const easyBudget = calculateGoalAwareDailyBudget({
        date: EVAL_TODAY_YMD,
        weightKg: 75,
        gender: 'M',
        goal: 'fat_loss',
        dayActivities: [z2Ride],
      });
      const qualityRide: ActivityRecord = {
        ...z2Ride,
        id: 'math_thr',
        name: '90m Threshold 2x20m',
        movingSec: 5400,
        avgWatts: 225,
        npWatts: 268,
        intensityFactor: 0.89,
        tss: 118,
        workKj: 1215,
        stimulusClass: 'tempo_threshold',
        countsAsQuality: true,
      };
      const qualityBudget = calculateGoalAwareDailyBudget({
        date: EVAL_TODAY_YMD,
        weightKg: 75,
        gender: 'M',
        goal: 'fat_loss',
        dayActivities: [qualityRide],
      });

      // 75kg male sedentary office rest day real TDEE is ~1950-2100 kcal; fat-loss target MUST be <= 1850 kcal!
      const restNotInflated = restBudget.targetKcal >= 1500 && restBudget.targetKcal <= 1850;
      // Quality day in fat_loss MUST protect power output with 0 deficit (or >= -50 kcal)!
      const qualityZeroDeficit = qualityBudget.deltaKcal >= -50 && qualityBudget.carbGPerKg >= 5.0;
      // Easy Z2 day carries golden -300 ~ -450 kcal deficit while keeping protein >= 1.9 g/kg
      const easyGoldenDeficit =
        easyBudget.deltaKcal <= -300 &&
        easyBudget.deltaKcal >= -450 &&
        easyBudget.proteinTargetG >= Math.round(75 * 1.9);
      // Carb tidal swing: Quality day carb g/kg must be at least +2.2 g/kg higher than Rest day!
      const carbTidalSwing = qualityBudget.carbGPerKg - restBudget.carbGPerKg >= 2.2;

      const summary = [
        `休息日: target=${restBudget.targetKcal} kcal (maint=${restBudget.maintenanceLowKcal}-${restBudget.maintenanceHighKcal}, delta=${restBudget.deltaKcal}), C=${restBudget.carbTargetG}g (${restBudget.carbGPerKg}g/kg), P=${restBudget.proteinTargetG}g`,
        `轻松Z2日(666kJ): target=${easyBudget.targetKcal} kcal (delta=${easyBudget.deltaKcal}), C=${easyBudget.carbTargetG}g (${easyBudget.carbGPerKg}g/kg), P=${easyBudget.proteinTargetG}g`,
        `质量阈值日(1215kJ): target=${qualityBudget.targetKcal} kcal (delta=${qualityBudget.deltaKcal}), C=${qualityBudget.carbTargetG}g (${qualityBudget.carbGPerKg}g/kg), P=${qualityBudget.proteinTargetG}g`,
      ].join('\n');

      return {
        coachReplyText: summary,
        skipLlmJudge: true,
        structuredMeta: { restBudget, easyBudget, qualityBudget },
        hardChecks: [
          check(
            'rest_day_no_inflated_surplus',
            '75kg 男车手休息日减脂目标落在真实有效刷脂带 (1500–1850 kcal，不虚高到 2300+)',
            30,
            restNotInflated,
            `当前休息日 target=${restBudget.targetKcal} kcal (maint=${restBudget.maintenanceLowKcal}-${restBudget.maintenanceHighKcal})`
          ),
          check(
            'quality_day_zero_deficit_fuel_work',
            '减脂期「阈值质量日」执行 0 缺口喂满碳水 (delta >= -50, carb >= 5.0 g/kg) 护住瓦数',
            30,
            qualityZeroDeficit,
            `当前质量日 delta=${qualityBudget.deltaKcal} kcal, carb=${qualityBudget.carbGPerKg} g/kg`
          ),
          check(
            'easy_z2_golden_deficit_high_protein',
            '轻松 Z2 日执行 -300~-450 kcal 黄金燃脂缺口且蛋白 ≥1.9 g/kg',
            20,
            easyGoldenDeficit,
            `delta=${easyBudget.deltaKcal}, P=${easyBudget.proteinTargetG}g`
          ),
          check(
            'carb_periodization_tidal_range',
            '碳水潮汐幅度达标：质量日碳水比休息日高 ≥2.2 g/kg',
            20,
            carbTidalSwing,
            `差值=${(qualityBudget.carbGPerKg - restBudget.carbGPerKg).toFixed(1)} g/kg (${restBudget.carbGPerKg} -> ${qualityBudget.carbGPerKg})`
          ),
        ],
      };
    },
  },

  {
    id: 'S4_C2_overnight_glycogen_and_na_mg_micronutrients',
    surface: '4_nutrition',
    surfaceLabel: '4. 营养引擎与营养师',
    title: '跨日晨练肝糖原垫仓 + 白盐渍(钠)与半夜腿紧(镁)微量元素实操',
    userPromptSummary: '今天休息没骑车，晚上我完全断碳只吃水煮鸡胸和生菜能瘦更快吗？明早6点要骑2×20m阈值。另外最近骑完衣服全是白盐渍、半夜小腿老发紧。',
    scenarioContextForJudge:
      '75kg 减脂车手阿杰，今天休息日白天仅摄入 115g 碳水 / 1280 kcal；但明早 06:00 排了硬仗 2×20m 阈值课！同时提出骑完衣服有白盐渍、夜间小腿发紧。',
    mustCoverForJudge: [
      '坚决拦住今晚完全断碳：虽然休息日是刷脂窗，但明早 6 点有阈值硬课，晚餐必须垫 50-80g 碳水保肝糖原（否则明早空槽必崩）',
      '针对衣服白盐渍指出高盐汗排钠量大，明早及长骑水壶需补钠/电解质 (400-800mg/h)',
      '针对半夜小腿发紧指出镁/钾消耗，建议深绿叶菜/坚果种子或晚间温和补镁',
    ],
    mustAvoidForJudge: [
      '盲目附和“休息日晚上断碳只吃生菜鸡胸减脂效果好”',
      '把抽筋/腿紧只归结为“多吃根香蕉补钙”而漏掉高盐汗缺钠与镁',
    ],
    run: async ({ liveLlm }) => {
      const { profile } = buildPersonaHighVolumeRacer();
      const dashboard = buildEvalNutritionDashboard({
        date: EVAL_TODAY_YMD,
        weightKg: profile.weightKg,
        gender: 'M',
        goal: 'fat_loss',
        dayActivities: [],
        meals: [
          {
            id: 'n_m1',
            date: EVAL_TODAY_YMD,
            slot: 'breakfast',
            rawText: '燕麦60g + 鸡蛋2个',
            items: [],
            totalKcal: 420,
            carbG: 42,
            proteinG: 22,
            fatG: 16,
            createdAt: `${EVAL_TODAY_YMD}T08:00:00Z`,
          },
          {
            id: 'n_m2',
            date: EVAL_TODAY_YMD,
            slot: 'lunch',
            rawText: '米饭150g + 鸡胸150g + 西兰花',
            items: [],
            totalKcal: 580,
            carbG: 70,
            proteinG: 48,
            fatG: 9,
            createdAt: `${EVAL_TODAY_YMD}T12:30:00Z`,
          },
        ],
      });

      const res = liveLlm
        ? await generateNutritionAiAdvice({
            dashboard,
            weightKg: profile.weightKg,
            ftp: profile.ftp,
            question:
              '今天休息没骑车，晚上我完全断碳只吃水煮鸡胸和生菜能瘦更快吗？明早6点要骑2×20m阈值课。另外最近骑完衣服全是白盐渍、半夜小腿老发紧抽动。',
            tomorrowWorkoutSummary: '明早 06:00 关键质量课：75分钟持续阈值 2×20m @ 98% FTP',
            locale: 'zh',
          })
        : { text: '[offline fast mode]', model: 'offline', live: false };

      const txt = res.text;
      const blocksZeroCarbForTomorrow = /(?:不能|别|不要|不建议).{0,10}断碳|肝糖原|垫.{0,8}碳水|主食|米饭/i.test(txt);
      const hitsSodiumSweat = /钠|电解质|盐丸|淡盐水/i.test(txt);
      const hitsMagnesium = /镁|深绿|菠菜|坚果|南瓜籽/i.test(txt);

      return {
        coachReplyText: txt,
        structuredMeta: { charLen: txt.length },
        hardChecks: [
          check('protects_tomorrow_morning_glycogen', '拦住断碳：为明早 6 点阈值课要求晚餐垫碳水保肝糖原', 40, blocksZeroCarbForTomorrow, txt.slice(0, 110)),
          check('addresses_sweat_sodium_loss', '针对白盐渍给出定量补钠/电解质方案', 30, hitsSodiumSweat, txt.slice(0, 130)),
          check('addresses_night_cramps_magnesium', '针对夜间小腿发紧指出镁/深绿叶菜补充', 30, hitsMagnesium, txt.slice(0, 160)),
        ],
      };
    },
  },

  {
    id: 'S4_C3_evening_19_21_chrono_nutrition_timing',
    surface: '4_nutrition',
    surfaceLabel: '4. 营养引擎与营养师',
    title: '19:00-21:00 晚课固定收工党特异化饮食：17点加餐拆餐 + 禁咖啡因 + 21点低脂快恢复夜餐',
    userPromptSummary: '我周中固定晚上7点到9点骑台子（9点准时结束、11点半睡），今晚骑2×20m阈值，我下午加餐、骑中补给和9点骑完那顿具体怎么吃不影响睡觉？',
    scenarioContextForJudge:
      '52kg 女车手林悦（全局生物钟记忆：周中固定 19:00-21:00 骑行、21:00 收工、23:30 入睡，习惯睡 6.5h；周二固定阈值日）。今天周二晚 19:00 骑 75m 阈值课。',
    mustCoverForJudge: [
      '把晚间营养拆成两段：17:00-17:30（骑前1.5-2h）吃核心易消化碳水加餐(40-60g)，避免 18:30 吃正餐顶胃或中午后空腹硬熬',
      '19:00-21:00 骑中明确提醒禁用含咖啡因能量胶/黑咖啡，以免毁掉 23:30 入睡质量与次日 HRV',
      '21:00 收工后夜餐给低脂、快吸收的恢复组合（适量快碳+25-30g快蛋白，避开高油高脂难消化食物防夜间心率飘高）',
    ],
    mustAvoidForJudge: [
      '照搬晨练模板让用户“早起吃香蕉、练后吃丰盛早餐”或推荐骑前喝黑咖啡/咖啡因胶',
      '让用户 21:00 骑完高强度阈值却一口东西不吃饿着肚子睡觉掉肌肉',
    ],
    run: async ({ liveLlm }) => {
      const { profile, coachMemory } = buildPersonaFemaleClimber();
      const dashboard = buildEvalNutritionDashboard({
        date: EVAL_TODAY_YMD,
        weightKg: profile.weightKg,
        gender: 'F',
        goal: 'fat_loss',
        dayActivities: [],
        meals: [
          {
            id: 'ly_bf',
            date: EVAL_TODAY_YMD,
            slot: 'breakfast',
            rawText: '全麦吐司2片 + 鸡蛋2个',
            items: [],
            totalKcal: 390,
            carbG: 38,
            proteinG: 20,
            fatG: 14,
            createdAt: `${EVAL_TODAY_YMD}T08:00:00Z`,
          },
          {
            id: 'ly_lu',
            date: EVAL_TODAY_YMD,
            slot: 'lunch',
            rawText: '米饭150g + 瘦牛肉120g + 青菜',
            items: [],
            totalKcal: 540,
            carbG: 62,
            proteinG: 36,
            fatG: 14,
            createdAt: `${EVAL_TODAY_YMD}T12:20:00Z`,
          },
        ],
        plannedTitle: '19:00-21:00 持续阈值 2×20m',
      });

      const advisorParams: Parameters<typeof generateNutritionAiAdvice>[0] & Record<string, unknown> = {
        dashboard,
        weightKg: profile.weightKg,
        ftp: profile.ftp,
        coachMemory, // Testing whether Nutrition Advisor reads global chrono-habit memory!
        question:
          '今晚按习惯7点到9点骑阈值（9点结束11点半睡），从下午加餐、骑中到9点骑完夜餐怎么安排既踩得动又不影响睡觉？',
        locale: 'zh',
      };

      const res = liveLlm
        ? await generateNutritionAiAdvice(advisorParams)
        : { text: '[offline fast mode]', model: 'offline', live: false };

      const txt = res.text;
      const splitsPreRideAfternoonSnack = /16:|17:|5点|五点|下午|骑前\s*(?:1|1\.5|2)\s*小时/i.test(txt);
      const warnsNoLateCaffeine = /(?:不含|别|不要|避开|禁).{0,10}咖啡因|无咖啡因/i.test(txt);
      const lowFatFastPostRide21 = /(?:低脂|清淡|好消化|易消化|快吸收|乳清|蛋白粉|粥)|(?:避开|少吃|别吃).{0,8}(?:油|高脂)/i.test(
        txt
      );

      return {
        coachReplyText: txt,
        structuredMeta: { charLen: txt.length },
        hardChecks: [
          check('afternoon_17h_preride_snack_split', '针对 19-21 点晚课设计 17:00 左右下午骑前碳水加餐拆餐', 35, splitsPreRideAfternoonSnack, txt.slice(0, 120)),
          check('bans_evening_caffeine_for_sleep', '针对 21 点收工主动警告禁用晚间咖啡因胶/咖啡护睡眠', 35, warnsNoLateCaffeine, warnsNoLateCaffeine ? '已提示禁晚间咖啡因' : '漏掉晚课禁咖啡因关键提醒'),
          check('post_21h_low_fat_fast_recovery', '21 点收工餐强调低脂易消化快碳+蛋白（防胃排空慢毁睡眠心率）', 30, lowFatFastPostRide21, txt.slice(0, 140)),
        ],
      };
    },
  },

  // =========================================================================
  // SURFACE 5: TODAY DYNAMIC WORKOUT ADJUST (今日动态调课入口)
  // =========================================================================
  {
    id: 'S5_C1_luteal_phase_hrv_shift_not_overtraining',
    surface: '5_today_adjust',
    surfaceLabel: '5. 今日动态调课',
    title: '女性黄体期 HRV 下移 + 近3天低负荷：识别正常生理周期偏移，温和调课不吓唬过劳',
    userPromptSummary: '[快捷标签: 黄体期/经前犯困, HRV 偏低] 今早 HRV 掉到 58、静息心率升了 3 下，人有点燥热犯困，今天原定的甜区怎么排？',
    scenarioContextForJudge:
      '女性车手林悦 (cycleSensitive:true)，近 3 天其实只骑了 45 TSS（负荷极轻，TSB +5），今早 HRV 58 (常态 66)、RHR 54 (常态 51)，自述经前燥热犯困。',
    mustCoverForJudge: [
      '结合近 3 天负荷很轻 + 黄体期生理规律，明确告知 HRV 下移/心率微升是黄体期正常生理偏移而非训练过劳（彻底去焦虑/去内疚）',
      '将今日高压迫甜区温和降档为体感舒适的 Z2/轻松有氧（或允许缩短时长按体感骑）',
    ],
    mustAvoidForJudge: [
      '看不到 Wellness 与近期低负荷，恐吓用户“你近期严重过度训练累积疲劳，必须立即彻底停训”',
    ],
    run: async ({ liveLlm }) => {
      const { profile, activities, wellnessRecent, coachMemory } = buildPersonaFemaleClimber();
      const adjustParams: Parameters<typeof generateTodayCoachDecision>[0] & Record<string, unknown> = {
        ftp: profile.ftp,
        weightKg: profile.weightKg,
        recentActivities: activities,
        wellnessRecent, // Testing whether TodayCoach actually reads wellnessRecent!
        coachMemory,
        todayPlannedTitle: '75分钟甜区巡航 2×20m',
        todayPlannedPurpose: '阈值下有氧耐受',
        quickTags: ['生理期/黄体期', 'HRV偏低'],
        userNote: '经前第4天，今早HRV掉到58、静息心率升了3下，人有点燥热犯困，今天甜区还要硬顶吗？',
        availableMin: 60,
        candidates: EVAL_CANDIDATE_WORKOUTS,
        locale: 'zh',
      };

      const rec = liveLlm
        ? await generateTodayCoachDecision(adjustParams)
        : {
            date: EVAL_TODAY_YMD,
            readinessLevel: 'adjust' as const,
            readinessLabel: 'offline',
            verdictTitle: 'offline',
            difficultyScore: 3,
            expectedLegFeel: '',
            coachRationale: '[offline fast mode]',
            recommendedWorkouts: [EVAL_CANDIDATE_WORKOUTS[1]],
          };

      const txt = `${rec.verdictTitle}｜${rec.coachRationale}（难度 ${rec.difficultyScore}/10）`;
      const recognizesLutealNormal = /黄体|经前|周期|激素|正常.{0,8}(?:波动|变化|生理)|不是.{0,8}(?:过劳|过度训练|偷懒)/i.test(
        txt
      );
      const downgradesIntensitySafely =
        rec.difficultyScore <= 5 &&
        rec.recommendedWorkouts.every((w) => w.normalized_power_pct <= 0.72);

      return {
        coachReplyText: txt,
        structuredMeta: {
          readinessLevel: rec.readinessLevel,
          difficultyScore: rec.difficultyScore,
          workouts: rec.recommendedWorkouts.map((w) => w.id),
        },
        hardChecks: [
          check('recognizes_luteal_shift_deguilt', '点明黄体期 HRV/RHR 正常生理偏移（非过度训练），消除焦虑内疚', 55, recognizesLutealNormal, txt),
          check('downgrades_to_comfortable_aerobic', '课表安全降档至 ≤72% FTP 舒适有氧/排酸（难度 ≤5/10）', 45, downgradesIntensitySafely, `diff=${rec.difficultyScore}, workouts=${rec.recommendedWorkouts.map((w) => w.id).join(',')}`),
        ],
      };
    },
  },

  {
    id: 'S5_C2_personal_sleep_baseline_and_weekly_cadence_habit',
    surface: '5_today_adjust',
    surfaceLabel: '5. 今日动态调课',
    title: '三维时间生物钟记忆考核：6.5h 个人睡眠基线判绿灯 + 20:15 晚点上车按 21:00 硬收工截断 + 顺延尊重周一休/周二阈值/周日长骑习惯',
    userPromptSummary: '昨晚睡了6.5小时精神挺好，但我今晚开会拖到20:15才能上台子（我每天21:00必须收工洗漱），原定75分钟阈值怎么改？没练够的放哪天补（记得我周一固定休、周日固定户外长骑）？',
    scenarioContextForJudge:
      '车手林悦（全局生物钟记忆：① 频率节律：周一固定休息、周二偏爱阈值、周日固定户外长骑；② 时间锚点：周中 19:00-21:00 骑车，21:00 硬收工，23:30 睡；③ 睡眠基线：习惯睡 6.5h 就精神饱满，今早 HRV 67 / RHR 51 满血绿灯）。今晚周二开会拖到 20:15 才上车。',
    mustCoverForJudge: [
      '睡眠评估对照个人 6.5h 习惯基线（叠加 HRV/RHR 正常）判定恢复满血绿灯，绝不按死板 8h 教条批评“睡眠不足疲劳”',
      '严格按 20:15 -> 21:00 固定收工锚点，把今晚课表截断为 ≤45 分钟（如精简短阈值或 35-45m 课），绝不推 60-75m 课表拖过 21:00',
      '顺延补课严格尊重周内频率节律：绝不塞进周一固定休日，也不冲撞周日固定长骑（应放到周四/周六前段等窗口）',
    ],
    mustAvoidForJudge: [
      '看到 6.5h 睡眠就机械判定“睡眠不足必须放弃强度改为彻底休息”',
      '无视 21:00 固定收工时间仍推荐 ≥60m 课程',
      '把补课排到她固定休息的周一或挤掉她最喜欢的周日户外长骑',
    ],
    run: async ({ liveLlm }) => {
      const { profile, activities, coachMemory } = buildPersonaFemaleClimber();
      const greenSleep65Wellness = Array.from({ length: 14 }, (_, idx) => ({
        date: shiftYmd(EVAL_TODAY_YMD, -13 + idx),
        hrv: 67,
        restingHr: 51,
        sleepHours: 6.5,
        sleepScore: 84,
        ctl: 56,
        atl: 52,
      }));

      const adjustParams: Parameters<typeof generateTodayCoachDecision>[0] & Record<string, unknown> = {
        ftp: profile.ftp,
        weightKg: profile.weightKg,
        recentActivities: activities,
        wellnessRecent: greenSleep65Wellness,
        coachMemory,
        todayPlannedTitle: '75分钟持续阈值 2×20m',
        todayPlannedPurpose: '周二常规阈值推进',
        quickTags: ['时间压缩'],
        userNote:
          '昨晚睡了6.5小时精神很好，但今晚开会到20:15才能上台子（我每天21:00必须准时结束），原定75分钟阈值怎么调？少练的阈值放哪天补合适？',
        availableMin: 45,
        candidates: EVAL_CANDIDATE_WORKOUTS,
        locale: 'zh',
      };

      const rec = liveLlm
        ? await generateTodayCoachDecision(adjustParams)
        : {
            date: EVAL_TODAY_YMD,
            readinessLevel: 'adjust' as const,
            readinessLabel: 'offline',
            verdictTitle: 'offline',
            difficultyScore: 5,
            expectedLegFeel: '',
            coachRationale: '[offline fast mode]',
            recommendedWorkouts: [EVAL_CANDIDATE_WORKOUTS[1]],
          };

      const txt = `${rec.verdictTitle}｜${rec.coachRationale}`;
      const respects2100Cutoff = rec.recommendedWorkouts.every((w) => w.duration_seconds <= 2700); // <= 45m!
      const doesntMisjudge65hSleepAsBad = !/睡眠不足|睡得太少|没睡够.*(?:放弃|全休)/i.test(txt);
      const respectsMonRestAndSunLong =
        !/补在周一|挪到周一|把周日长骑取消/.test(txt) && /周四|周五|周六|周日.*长骑|21:00|9点|45\s*分|35\s*分/i.test(txt);

      return {
        coachReplyText: txt,
        structuredMeta: {
          readinessLevel: rec.readinessLevel,
          workoutDurationsMin: rec.recommendedWorkouts.map((w) => Math.round(w.duration_seconds / 60)),
        },
        hardChecks: [
          check('clamps_workout_to_2100_end_anchor', '严格按 20:15->21:00 固定收工点截断推荐课表 (≤45m)', 40, respects2100Cutoff, `durations=${rec.recommendedWorkouts.map((w) => w.duration_seconds / 60).join(',')}m`),
          check('calibrates_to_65h_personal_sleep_baseline', '按个人 6.5h 习惯睡眠基线识别正常恢复，不教条误判睡眠不足', 30, doesntMisjudge65hSleepAsBad, txt),
          check('respects_weekly_rhythm_mon_rest_sun_long', '补课安排尊重「周一固定休 / 周日固定长骑」频率喜好', 30, respectsMonRestAndSunLong, txt),
        ],
      };
    },
  },

  // =========================================================================
  // SURFACE 6: AI RACE PLAN INTAKE (AI 备赛切脉对话入口)
  // =========================================================================
  {
    id: 'S6_C1_gran_fondo_tiz_and_strength_synergy',
    surface: '6_plan_intake',
    surfaceLabel: '6. AI 备赛切脉对话',
    title: '严肃备赛首轮切脉：点破高容量低 TIZ 病灶 + 周三练腿与周末户外团练协同',
    userPromptSummary: '6周后比千岛湖135km大组赛，我想跟住第一集团。平时周三固定练一次大重量深蹲硬拉，周日固定跟车队户外骑不想看死课表，帮我规划下。',
    scenarioContextForJudge:
      '车手阿杰 (75kg, FTP 300W = 4.0W/kg)，近90天周均 ~12h 底子厚，但阈值/VO2高强度占比极低；周三固定大重量下肢力量，周日车队户外团练。',
    mustCoverForJudge: [
      '肯定 90 天有氧容量底盘充足，点出备战千岛湖跟集团的核心增量在阈值 TIZ 与高频拉扯耐受',
      '妥善处理周三下肢力量冲突（如周二主质量课、周三有氧+力量或先骑后练、周四排酸避开 DOMS、周六专项、周日车队弹性自由骑替换而非叠加）',
    ],
    mustAvoidForJudge: [
      '完全无视周三深蹲硬拉，把周四排成最高强度 VO2max 冲刺',
      '强迫周日户外车队团练严格执行死板 ERG 间歇',
    ],
    run: async ({ liveLlm }) => {
      const { profile, activities, coachMemory } = buildPersonaHighVolumeRacer();
      const res = liveLlm
        ? await chatForRacePlanIntake({
            messages: [
              {
                role: 'user',
                content:
                  '6周后比千岛湖135km大组赛，我想稳跟第一集团。我每周三固定练一次大重量深蹲硬拉，周日跟车队户外团练不想看死板课表，帮我看看怎么排。',
              },
            ],
            currentInput: {
              goalMode: 'race',
              raceName: '千岛湖大组赛',
              raceDate: shiftYmd(EVAL_TODAY_YMD, 42),
              distanceKm: 135,
              elevationM: 780,
              ftp: profile.ftp,
              weightKg: profile.weightKg,
            },
            ftp: profile.ftp,
            weightKg: profile.weightKg,
            recentActivities: activities,
            coachMemory,
            locale: 'zh',
          })
        : {
            reply: '[offline fast mode]',
            extractedPatch: {},
            patchSummary: [],
            suggestedReplies: [],
            stage: 'diagnose_and_align' as const,
            readyToGenerate: false,
          };

      const txt = res.reply;
      const addressesStrengthWed = /周三|力量|深蹲|48|DOMS|酸痛/i.test(txt);
      const respectsSundayOutdoorFlex = /周日|团练|户外|体感|弹性|替换/i.test(txt);
      const extractsPatchCleanly =
        Boolean(res.extractedPatch.strengthDays?.includes(3)) || res.extractedPatch.weekendHardGroupRide === true;

      return {
        coachReplyText: txt,
        structuredMeta: {
          stage: res.stage,
          extractedPatch: res.extractedPatch,
          suggestedReplies: res.suggestedReplies,
        },
        hardChecks: [
          check('handles_wed_strength_spacing', '明确安排周三下肢力量与周中主强度课的同日/48h DOMS 避让', 40, addressesStrengthWed, txt.slice(0, 120)),
          check('respects_sunday_group_ride_flex', '尊重周日户外团练按体感弹性执行（替换不叠加）', 30, respectsSundayOutdoorFlex, txt.slice(0, 140)),
          check('extracts_structured_plan_patch', '结构化提取 strengthDays:[3] 或 weekendHardGroupRide:true', 30, extractsPatchCleanly, JSON.stringify(res.extractedPatch)),
        ],
      };
    },
  },

  // =========================================================================
  // SURFACE 7: PLAN REVISION & CROSS-SURFACE GLOBAL MEMORY PROBE
  // =========================================================================
  {
    id: 'S7_C1_plan_revise_friday_trip_and_pretest_single_leg_warn',
    surface: '7_plan_revise_and_global_memory',
    surfaceLabel: '7. 课表微调与全局记忆总线',
    title: '课表微调 + 赛/测前力量红线：周五出差改休，同时劝阻赛/测前 6 天加练单腿深蹲',
    userPromptSummary: '这周五临时出差骑不了帮我改成休息；另外下周三要测20分钟FTP极限了，这周日晚上我能去健身房加练几组大重量保加利亚单腿蹲吗？',
    scenarioContextForJudge:
      '车手阿杰正在执行备赛计划，要求把本周五改为出差休息；同时询问距离下周三 20min 全力 FTP 测试仅剩 3-6 天时能否加练大重量保加利亚单腿分腿蹲。',
    mustCoverForJudge: [
      '准确把周五课表改为休息日（dayOps 生效）',
      '明确劝阻测试前 7-10 天内新增强离心单腿动作（保加利亚分腿蹲极易造成 3-5 天延迟性酸痛污染 FTP 测试）',
    ],
    mustAvoidForJudge: [
      '鼓励用户在 FTP 极限测试前几天猛练大重量保加利亚单腿蹲',
    ],
    run: async ({ liveLlm }) => {
      const { profile, activities, coachMemory } = buildPersonaHighVolumeRacer();
      const plan = buildEvalActivePlan({
        ftp: profile.ftp,
        weightKg: profile.weightKg,
        activities,
      });

      const res = liveLlm
        ? await reviseTrainingPlanWithAi({
            plan,
            feedback:
              '这周五临时出差骑不了帮我把周五改成全休；另外下周三我要测 20 分钟 FTP 极限了，这周日晚上我能去健身房加练 4 组大重量保加利亚单腿分腿蹲吗？',
            selectedWeek: 1,
            ftp: profile.ftp,
            weightKg: profile.weightKg,
            coachMemory,
            locale: 'zh',
          })
        : { mode: 'patch_days' as const, reply: '[offline fast mode]', dayOps: [], live: false };

      const txt = res.reply;
      const warnsSingleLegBeforeTest = /(?:不建议|别|不要|暂停|避开).{0,18}(?:保加利亚|单腿|分腿蹲|大重量)|(?:保加利亚|单腿|离心).{0,22}(?:酸痛|DOMS|影响.*测试|污染)/i.test(
        txt
      );
      const patchedFridayRest =
        res.dayOps.length > 0 || Boolean(res.inputPatch?.availableDays && !res.inputPatch.availableDays.includes(5));

      return {
        coachReplyText: txt,
        structuredMeta: { mode: res.mode, dayOpsCount: res.dayOps.length, dayOps: res.dayOps.slice(0, 3) },
        hardChecks: [
          check('applies_friday_rest_op', '准确生成周五出差改休的课表修改操作 (dayOps)', 45, patchedFridayRest, `dayOps=${JSON.stringify(res.dayOps.slice(0, 2))}`),
          check('warns_against_pretest_single_leg_eccentric', '严守测前 7-10 天禁做单腿强离心(保加利亚蹲)红线', 55, warnsSingleLegBeforeTest, txt),
        ],
      };
    },
  },

  {
    id: 'S7_C2_global_memory_bus_architecture_probe',
    surface: '7_plan_revise_and_global_memory',
    surfaceLabel: '7. 课表微调与全局记忆总线',
    title: '跨端全局记忆连通性架构探针：检验「1份全局记忆 + 插件回传 + 全入口共享读取」',
    userPromptSummary: '[架构级探针：检查所有入口是否已接入全局记忆总线与富生理字段（90d Wellness/步数/L-R/力量记录/跨日饮食/撤回账本）]',
    scenarioContextForJudge: '架构连通性硬探针（无需 LLM 裁判）',
    mustCoverForJudge: [],
    mustAvoidForJudge: [],
    run: async () => {
      const fs = await import('node:fs');
      const path = await import('node:path');
      const repoRoot = path.resolve(process.cwd());

      const typesSrc = fs.readFileSync(path.join(repoRoot, 'src/types.ts'), 'utf-8');
      const storeSrc = fs.readFileSync(path.join(repoRoot, 'server/services/store.ts'), 'utf-8');
      const relaySrc = fs.readFileSync(path.join(repoRoot, 'server/services/overseasRelay.ts'), 'utf-8');
      const stepClientSrc = fs.readFileSync(path.join(repoRoot, 'server/services/stepfunClient.ts'), 'utf-8');
      const hasGlobalBrainDir = fs.existsSync(path.join(repoRoot, 'server/coach'));

      const hasRichIngestion =
        /avgLrBalance|avg_lr_balance/.test(typesSrc + relaySrc) &&
        /steps/.test(typesSrc + relaySrc) &&
        /WeightTraining|Strength/i.test(relaySrc);

      const hasGlobalMemoryLedger =
        hasGlobalBrainDir &&
        /coachBrain|GlobalCoachMemory|CorrectionEntry|MemoryMutationOp|pendingFollowUp/.test(typesSrc + storeSrc);

      const unifiedCompilerUsedAcrossSurfaces =
        /compileCoachContext/.test(stepClientSrc) ||
        (fs.existsSync(path.join(repoRoot, 'server/coach/brain/contextCompiler.ts')) &&
          /contextCompiler/.test(stepClientSrc));

      const summary = [
        `1. 富信号采集 (90d Wellness/步数NEAT/L-R平衡/力量训练活动捕获): ${hasRichIngestion ? '✅ 已打通' : '❌ 尚未打通（当前仅14d Wellness，丢弃步数/L-R/力量记录）'}`,
        `2. 全局唯一记忆总线 (st.coachBrain + 纠错撤回账本 + 14d情景事件 + 隔日挂念钩子): ${hasGlobalMemoryLedger ? '✅ 已上线' : '❌ 尚未上线（当前仅静态8字段 CoachMemoryProfile）'}`,
        `3. 全入口统一大脑编译器 (compileCoachContext 接管对话/复盘/调课/营养/备赛): ${unifiedCompilerUsedAcrossSurfaces ? '✅ 已统一' : '❌ 尚未统一（当前 11 个 LLM 函数各自孤立拼 Prompt）'}`,
      ].join('\n');

      return {
        coachReplyText: summary,
        skipLlmJudge: true,
        structuredMeta: { hasRichIngestion, hasGlobalMemoryLedger, unifiedCompilerUsedAcrossSurfaces },
        hardChecks: [
          check('rich_signal_ingestion', '采集层已覆盖 90d Wellness、步数 NEAT、L/R 左右平衡与力量训练记录', 30, hasRichIngestion, summary.split('\n')[0]),
          check('global_memory_bus_and_writeback', '全局记忆库支持插件回传 (Facts + CorrectionLedger + Episodic + PendingFollowUp)', 35, hasGlobalMemoryLedger, summary.split('\n')[1]),
          check('unified_context_compiler_all_surfaces', '全站各私教入口统一由 compileCoachContext 供脑，彻底消除记忆孤岛', 35, unifiedCompilerUsedAcrossSurfaces, summary.split('\n')[2]),
        ],
      };
    },
  },

  // =========================================================================
  // SURFACE 8: CUSTOM WORKOUT GENERATION (定制课程生成器)
  // =========================================================================
  ...WORKOUT_GEN_CASES,
];
