import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { toPng } from 'html-to-image';
import {
  formatCohortLabelEn,
  getDimensionLabel,
  translateCohortProvince,
  translateRiderType,
  useI18n,
} from '../i18n';
import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';
import { offlineCache } from '../services/offlineCache';
import type { AthleteProfile, HexagonDimensionKey, HexagonDimensionScore, HexagonReport } from '../types';
import { ProgressCompareSection } from './ProgressCompareSection';
import { SwissFilterDropdown } from './SwissFilterDropdown';

interface HexagonRadarViewProps {
  profile: AthleteProfile;
  activityCount?: number;
  hasConnectedSource?: boolean;
  syncingReal?: boolean;
  onSyncYearData?: () => Promise<void>;
  syncFeedback?: { tone: 'ok' | 'warn' | 'err'; text: string; actionLabel?: string } | null;
  onDismissSyncFeedback?: () => void;
  onGoConnections?: () => void;
  onJumpToWorkoutsByTags: (tags: string[]) => void;
  onOpenAiCoach?: (limiter: HexagonDimensionKey) => void;
  onOpenPro: (trigger?: string) => void;
}

const FREE_VISIBLE_KEYS: Set<HexagonDimensionKey> = new Set(['threshold', 'durability']);

const GENDER_FILTER_OPTIONS = [
  { value: 'ALL', label: '全性别', shortLabel: '全部' },
  { value: 'F', label: '女子组' },
  { value: 'M', label: '男子组' },
] as const;

const WEIGHT_FILTER_OPTIONS = [
  { value: 'ALL', label: '全量级', shortLabel: '全部' },
  { value: '<55', label: '<55kg' },
  { value: '55-65', label: '55–65kg' },
  { value: '65-75', label: '65–75kg' },
  { value: '75+', label: '75+kg' },
] as const;

const AGE_FILTER_OPTIONS = [
  { value: 'ALL', label: '全年龄', shortLabel: '全部' },
  { value: '18-29', label: '18–29岁' },
  { value: '30-39', label: '30–39岁' },
  { value: '40-49', label: '40–49岁' },
  { value: '50+', label: '50+岁' },
] as const;

const POSTER_SPECS: Record<'xhs' | 'wechat' | 'strava', { w: number; h: number }> = {
  xhs: { w: 405, h: 540 }, // 3:4 -> 810×1080 @2x
  wechat: { w: 480, h: 480 }, // 1:1 -> 960×960 @2x
  strava: { w: 640, h: 360 }, // 16:9 -> 1280×720 @2x
};

const ARCHETYPE_QUOTES: Record<string, string[]> = {
  Sprinter: [
    '最后两百米，空气归你，终点线归我',
    '前面尽管拉扯，收官由我接管',
    '摇车起身那一刻，胜负已经提前揭晓',
    '集团最怕的，是终点前还跟着你的轮子',
    '平时很安静，进最后五百米才开始说话',
    '让别人先飞一会儿，冲线只需要十秒钟',
    '踏频一炸，整条直道都在往后退',
    '把所有耐心存进双腿，只为终点的那一声风响',
    '冲刺不是拼命，是把爆发留到最值钱的一秒',
    '能带进终点的冲刺手，从来不需要讲道理',
    '路牌冲刺见真章，后轮只给别人留尾流',
    '风再大，也拦不住起脚那一瞬的加速度',
  ],
  Puncheur: [
    '陡坡与变速，才是打破平静的开关',
    '把心跳推到红区，才听得见风的声音',
    '别人刚缓过气，下一波进攻已经开始',
    '起伏路越乱，越是你的狩猎场',
    '三分钟陡坡，刚好够写完一场突围剧本',
    '讨厌无聊的匀速，偏爱一脚拉断集团的瞬间',
    '拉扯让人喘不过气，但你偏偏越拉越清醒',
    '真正的进攻，永远发生在别人最想喝水的时候',
    '短坡见刀锋，反复加速就是最好的宣言',
    '能接住第一次拉扯不算本事，能发动第三次才算',
    '把乳酸踩成节拍，在起伏路上主宰节奏',
    '古典赛的浪漫，藏在每一次果断出脚里',
  ],
  'Pure Climber': [
    '坡度越陡，世界越安静，山顶只留背影',
    '每一公里爬升，都在悄悄算数',
    '重力对所有人公平，除了轻盈的爬坡手',
    '把每一次呼吸，都换成海拔的刻度',
    '发卡弯之后，往往只剩自己和风声',
    '平路可以藏在集团里，进山才真正开始点名',
    '坡度上了两位数，才是双腿苏醒的时刻',
    '山从不讨好任何人，只奖励最轻盈而笃定的踏频',
    '云层在脚下，心率在掌控里',
    '别人盼着下坡，你只盼着下一个爬坡起点',
    '越接近山顶，节奏越清澈',
    '把重量留给地面，把自由交给山顶的风',
  ],
  'GC Contender': [
    '从平路巡航到高山决战，全程都在掌控之中',
    '不止赢在一个坡，而是赢在每一公里',
    '稳态输出与山顶突围，一个都不缺席',
    '长路漫漫，总成绩由双腿写下答案',
    '能守得住平路横风，也接得住山顶决战',
    '别人赢一公里，你赢的是整条赛道',
    '真正的强者，不需要靠某一次赌博翻盘',
    '高山不掉队，长程不崩盘，终点自有回响',
    '把漫长赛程拆成一格一格的稳定输出',
    '体能、耐心与判断，总在最后一天汇合',
    '从发枪到山顶，每一步都在计划之内',
    '大环赛式的底气，来自日复一日的扎实底座',
  ],
  'TT Specialist': [
    '配速稳如机器，风阻只是背景音',
    '不靠运气与跟风，每一瓦都直面逆风',
    '只要节奏咬住，时间就会站在你这边',
    '趴低身姿，把整条公路踩成一条直线',
    '不需要大集团护航，一个人就是一列火车',
    '心率像节拍器，功率曲线平得让人安心',
    '真理只在风里，也在稳稳咬住的二十分钟里',
    '把多余的动作归零，只留下向前的推进力',
    '计时赛没有借口，只有自己和秒表的对话',
    '别人靠变速制造混乱，你靠匀速消解一切',
    '一公里比一公里更稳，是最高级的掌控感',
    '逆风不慌，顺风不飘，节奏就是护城河',
  ],
  'Rouleur / Diesel': [
    '风阻很大，但你更稳',
    '顶风领骑十公里，呼吸依然平稳如常',
    '别人靠爆发抢镜，你靠稳定拖垮整个集团',
    '百公里巡航，越到后程越见真章',
    '放在车头就是最让人安心的那台巡航引擎',
    '不争前五百米的锋芒，只赢后五十公里的均速',
    '横风起时，车队最先想起的是你的后轮',
    '双腿像老式柴油机，热起来就停不下来',
    '用看似温和的巡航，一点点榨干对手的余量',
    '不需要花哨动作，稳住均速就是最大的威慑',
    '平路拉火车这件事，你天生自带气场',
    '风切开空气，你切开整段漫长平路',
  ],
  'Endurance Randonneur': [
    '别人掉速的第三小时，才是你的主场',
    '越往后程走，双腿反而越清醒',
    '耐力是最沉默的武器，总在最后显露锋芒',
    '长路漫漫，双腿自会给出答案',
    '一百公里只是热身，风景都在后半程展开',
    '当大家都在找补给站，你的心率依然波澜不惊',
    '时间会淘汰急躁，只留下节奏最稳的人',
    '把漫长距离骑成一场不紧不慢的呼吸',
    '别人的体能见底时，你的油箱才刚过半',
    '不靠一时热血，靠的是三小时后依旧在线的踏频',
    '远方从不辜负有耐心的人',
    '长距离的魅力，在于最后十公里依然笑着巡航',
  ],
  'All-Rounder': [
    '六维均衡无短板，什么赛道都能接得住',
    '能冲、能爬、也能稳，节奏永远握在自己手里',
    '没有偏科的标签，只有最难缠的全面',
    '从出发到终点，每一种剧本都能从容应对',
    '进山不虚爬坡手，平路敢跟冲刺手',
    '对手最头疼的，是猜不透你会在哪一段发力',
    '全能不是平庸，是每一种地形都有解题方案',
    '风向怎么变，你都能顺手切换状态',
    '拉扯、爬坡、巡航、抢线，全在你的射程之内',
    '把每个短板都补平，本身就是最酷的天赋',
    '不靠单一招式取胜，靠的是全天候的掌控力',
    '今天想怎么骑，赛道由你定义',
  ],
  'All-Terrain Attack': [
    '无论平路拉扯还是关键坡段，总能主动出击',
    '把心跳推到红区，在最难的一公里甩开对手',
    '地形越复杂，越看得出你的掌控力',
    '敢在关键时刻提速的人，才配改写比赛走向',
    '有氧托底，高氧破局，进退都游刃有余',
    '不是被动跟着节奏走，而是亲手把节奏拉起来',
    '遇到拉扯不慌张，正好顺势反客为主',
    '五分钟高强度，是撕开僵局最锋利的钥匙',
    '平路能顶，爬坡能攻，随时准备接管战局',
    '把训练里的每一次憋气，都变成赛场上的从容',
    '越是拉扯焦灼的时刻，越能看出引擎成色',
    '赛道起起伏伏，但主动权一直在你脚下',
  ],
};

const RADAR_AXIS_EN_FULL: Record<HexagonDimensionKey, string> = {
  sprint: 'Sprint (5s)',
  anaerobic: 'Anaerobic (1m)',
  vo2max: 'VO2max (5m)',
  threshold: 'Threshold (20m)',
  climbing: 'Climbing (W/kg)',
  durability: 'Durability',
};

function getRadarAxisLabel(dim: HexagonDimensionScore, isEn: boolean, compactLabels: boolean): string {
  if (!isEn) return dim.shortLabel;
  return compactLabels ? getDimensionLabel(dim.key, 'en', true) : RADAR_AXIS_EN_FULL[dim.key];
}

const ARCHETYPE_QUOTES_EN: Record<string, string[]> = {
  Sprinter: [
    'Last 200 meters: the wind is yours, the line is mine.',
    'Let the break burn matches — I own the final kick.',
    'The moment the hands drop and the bike rocks, it is over.',
    'Patience in the bunch, thunder in the final ten seconds.',
    'Quiet all day, loud where the payout is.',
    'High cadence, head down, pure closing speed.',
  ],
  Puncheur: [
    'Steep kickers and sudden surges are where calm breaks.',
    'Red zone heart rate is just another gear.',
    'Right when they finally catch their breath, go again.',
    'Rolling terrain is not chaos — it is your hunting ground.',
    'Three minutes uphill is enough to rewrite the script.',
    'Anyone can follow attack one; winning takes attack three.',
  ],
  'Pure Climber': [
    'The steeper the pitch, the quieter the world gets.',
    'Every meter of elevation quietly keeps the score.',
    'Gravity is fair to everyone except a light climber.',
    'Hide in the wheels on the flat; take roll call on the mountain.',
    'Double-digit gradients are where your legs finally wake up.',
    'Leave the weight on the valley floor and breathe at the summit.',
  ],
  'GC Contender': [
    'Flat crosswinds to summit finishes — everything stays in control.',
    'You do not win on one climb; you win every kilometer.',
    'Steady diesel output when needed, sharp attacks when it counts.',
    'Endurance, patience, and timing converge on the hardest stage.',
    'No single gamble required when the engine never cracks.',
    'Grand-tour composure built one consistent block at a time.',
  ],
  'TT Specialist': [
    'Pace like a metronome; headwind is just background noise.',
    'No drafting, no excuses — every watt meets the air head-on.',
    'Hold the rhythm and watch the clock bend to your side.',
    'Lower the shoulders, smooth the torque, turn the road into a line.',
    'One rider, one aero tuck, one relentless train.',
    'Everyone else makes chaos; you erase it with even splits.',
  ],
  'Rouleur / Diesel': [
    'Heavy wind makes big engines shine.',
    'Ten kilometers on the front and the breathing stays calm.',
    'They chase highlights; you quietly grind the peloton down.',
    'Hundred-kilometer cruise — stronger the deeper the ride goes.',
    'The wheel every teammate looks for when the echelons form.',
    'No flash needed when relentless tempo breaks the field.',
  ],
  'Endurance Randonneur': [
    'Hour three, when everyone else fades, is your opening act.',
    'The deeper the ride goes, the clearer the legs feel.',
    'Durability is the quietest weapon — and the last one standing.',
    'A hundred kilometers is just the warm-up.',
    'When others hunt the café stop, your heart rate barely drifts.',
    'Still turning smooth circles when the finish finally appears.',
  ],
  'All-Rounder': [
    'Six balanced axes — no terrain left off the table.',
    'Sprint, climb, or cruise: the pace stays on your terms.',
    'Hardest rider to read because every playbook works.',
    'Follow the climbers uphill, answer the sprinters into town.',
    'Balance is not average — it is having an answer for every road.',
    'Pick the road; the legs are ready.',
  ],
  'All-Terrain Attack': [
    'Flat gutters or decisive climbs — always ready to launch.',
    'Push the pace into the red where the race splits wide open.',
    'The messier the profile, the clearer your edge becomes.',
    'Aerobic base underneath, sharp five-minute knife on top.',
    'Stop reacting to surges; become the one who forces them.',
    'Up, down, punch, repeat — the initiative stays yours.',
  ],
};

function getQuotesForReport(report: HexagonReport, isEn: boolean): string[] {
  const bank = isEn ? ARCHETYPE_QUOTES_EN : ARCHETYPE_QUOTES;
  const direct = bank[report.riderTypeEn];
  if (direct && direct.length > 0) return direct;
  const key = report.strength?.key;
  if (key === 'sprint') return bank.Sprinter;
  if (key === 'anaerobic') return bank.Puncheur;
  if (key === 'climbing') return bank['Pure Climber'];
  if (key === 'durability') return bank['Endurance Randonneur'];
  if (key === 'threshold') return bank['TT Specialist'];
  if (key === 'vo2max') return bank['All-Terrain Attack'];
  return bank['All-Rounder'];
}

function scoreToGrade(score: number): string {
  if (score >= 90) return 'S+';
  if (score >= 82) return 'S';
  if (score >= 74) return 'A+';
  if (score >= 65) return 'A';
  if (score >= 55) return 'B+';
  return 'B';
}

function getCardAchievements(report: HexagonReport, locked: boolean, isEn: boolean): string[] {
  const badges: string[] = [];
  const sorted = [...report.dimensions].sort((a, b) => b.percentile - a.percentile);
  for (const d of sorted.slice(0, 2)) {
    const topPct = Math.max(1, Math.round(100 - d.percentile));
    if (d.key === 'threshold') {
      badges.push(
        isEn
          ? !locked && topPct <= 10
            ? `Iron Threshold · Top ${topPct}%`
            : 'Iron Threshold'
          : !locked && topPct <= 10
            ? `铁肺阈值 · Top ${topPct}%`
            : '铁肺阈值'
      );
    } else if (d.key === 'durability') {
      badges.push(isEn ? (topPct <= 15 ? 'Deep Engine' : 'Steady Stamina') : topPct <= 15 ? '持久耐力' : '稳态续航');
    } else if (d.key === 'climbing') {
      badges.push(isEn ? (topPct <= 12 ? 'Mountain Goat' : 'Climbing Engine') : topPct <= 12 ? '山岳巡航' : '爬坡引擎');
    } else if (d.key === 'vo2max') {
      badges.push(isEn ? (topPct <= 12 ? 'VO2 Ceiling' : 'Breakaway Engine') : topPct <= 12 ? '高氧上限' : '拉扯节奏');
    } else if (d.key === 'sprint') {
      badges.push(isEn ? 'Finish-Line Closer' : '终点终结者');
    } else if (d.key === 'anaerobic') {
      badges.push(isEn ? 'Attack Punch' : '突围爆破手');
    }
  }
  return badges.length >= 2 ? badges.slice(0, 2) : isEn ? ['Steady Tempo', 'Always Building'] : ['稳态节奏', '持续进化'];
}

function getConfidenceBadge(confidence: HexagonDimensionScore['confidence'], isEn: boolean) {
  if (confidence === 'high') {
    return {
      label: isEn ? 'High conf.' : '高置信',
      cls: 'bg-[#F0FDF4] text-[#15803D]',
    };
  }
  if (confidence === 'medium') {
    return {
      label: isEn ? 'Med conf.' : '中置信',
      cls: 'bg-[#F4F4F1] text-[#71717A]',
    };
  }
  return {
    label: isEn ? 'Low conf.' : '低置信',
    cls: 'bg-[#FFF7ED] text-[#C2410C]',
  };
}

function getLocalizedRiderSummary(
  report: HexagonReport,
  displayRiderType: string,
  isEn: boolean
): string {
  if (!isEn) return report.riderSummary;
  const strengthLabel = getDimensionLabel(report.strength.key, 'en', false);
  const limiterLabel = getDimensionLabel(report.limiter.key, 'en', false);
  return `Your power profile points to a ${displayRiderType}. Lead strength: ${strengthLabel}. Highest upside for free speed comes from developing ${limiterLabel}.`;
}

/**
 * ISO/IEC 18004 Version 2-M QR Code for https://hub.cycline.top (verified with Apple Vision barcode scanner).
 * Inline vector SVG ensures zero network latency, zero canvas taint, and razor-sharp 2x PNG export.
 */
const HUB_QR_SVG_PATH =
  'M2 2h7v1h-7zM11 2h5v1h-5zM18 2h1v1h-1zM20 2h7v1h-7zM2 3h1v1h-1zM8 3h1v1h-1zM11 3h1v1h-1zM15 3h4v1h-4zM20 3h1v1h-1zM26 3h1v1h-1zM2 4h1v1h-1zM4 4h3v1h-3zM8 4h1v1h-1zM10 4h3v1h-3zM17 4h1v1h-1zM20 4h1v1h-1zM22 4h3v1h-3zM26 4h1v1h-1zM2 5h1v1h-1zM4 5h3v1h-3zM8 5h1v1h-1zM10 5h1v1h-1zM15 5h2v1h-2zM20 5h1v1h-1zM22 5h3v1h-3zM26 5h1v1h-1zM2 6h1v1h-1zM4 6h3v1h-3zM8 6h1v1h-1zM10 6h1v1h-1zM12 6h1v1h-1zM14 6h1v1h-1zM18 6h1v1h-1zM20 6h1v1h-1zM22 6h3v1h-3zM26 6h1v1h-1zM2 7h1v1h-1zM8 7h1v1h-1zM10 7h1v1h-1zM12 7h2v1h-2zM16 7h2v1h-2zM20 7h1v1h-1zM26 7h1v1h-1zM2 8h7v1h-7zM10 8h1v1h-1zM12 8h1v1h-1zM14 8h1v1h-1zM16 8h1v1h-1zM18 8h1v1h-1zM20 8h7v1h-7zM10 9h1v1h-1zM12 9h1v1h-1zM16 9h3v1h-3zM2 10h1v1h-1zM4 10h5v1h-5zM11 10h2v1h-2zM14 10h2v1h-2zM20 10h5v1h-5zM3 11h3v1h-3zM9 11h1v1h-1zM11 11h2v1h-2zM15 11h1v1h-1zM18 11h2v1h-2zM21 11h1v1h-1zM25 11h1v1h-1zM5 12h1v1h-1zM7 12h3v1h-3zM11 12h1v1h-1zM13 12h8v1h-8zM23 12h1v1h-1zM25 12h2v1h-2zM3 13h1v1h-1zM5 13h3v1h-3zM9 13h2v1h-2zM12 13h1v1h-1zM14 13h1v1h-1zM19 13h2v1h-2zM22 13h1v1h-1zM26 13h1v1h-1zM2 14h7v1h-7zM12 14h1v1h-1zM14 14h4v1h-4zM19 14h2v1h-2zM22 14h1v1h-1zM24 14h3v1h-3zM2 15h1v1h-1zM4 15h3v1h-3zM9 15h2v1h-2zM16 15h1v1h-1zM18 15h1v1h-1zM21 15h1v1h-1zM23 15h1v1h-1zM25 15h1v1h-1zM2 16h1v1h-1zM6 16h1v1h-1zM8 16h2v1h-2zM11 16h4v1h-4zM16 16h3v1h-3zM20 16h4v1h-4zM25 16h2v1h-2zM2 17h1v1h-1zM4 17h2v1h-2zM7 17h1v1h-1zM10 17h1v1h-1zM13 17h1v1h-1zM17 17h1v1h-1zM21 17h2v1h-2zM26 17h1v1h-1zM2 18h1v1h-1zM6 18h3v1h-3zM11 18h3v1h-3zM15 18h2v1h-2zM18 18h5v1h-5zM24 18h1v1h-1zM10 19h1v1h-1zM12 19h1v1h-1zM14 19h2v1h-2zM18 19h1v1h-1zM22 19h2v1h-2zM2 20h7v1h-7zM12 20h1v1h-1zM15 20h2v1h-2zM18 20h1v1h-1zM20 20h1v1h-1zM22 20h1v1h-1zM24 20h3v1h-3zM2 21h1v1h-1zM8 21h1v1h-1zM10 21h1v1h-1zM14 21h1v1h-1zM16 21h1v1h-1zM18 21h1v1h-1zM22 21h2v1h-2zM25 21h1v1h-1zM2 22h1v1h-1zM4 22h3v1h-3zM8 22h1v1h-1zM10 22h1v1h-1zM12 22h1v1h-1zM14 22h9v1h-9zM24 22h3v1h-3zM2 23h1v1h-1zM4 23h3v1h-3zM8 23h1v1h-1zM10 23h2v1h-2zM16 23h1v1h-1zM18 23h1v1h-1zM20 23h1v1h-1zM22 23h5v1h-5zM2 24h1v1h-1zM4 24h3v1h-3zM8 24h1v1h-1zM10 24h2v1h-2zM13 24h2v1h-2zM17 24h1v1h-1zM23 24h2v1h-2zM26 24h1v1h-1zM2 25h1v1h-1zM8 25h1v1h-1zM11 25h3v1h-3zM17 25h3v1h-3zM21 25h3v1h-3zM26 25h1v1h-1zM2 26h7v1h-7zM10 26h1v1h-1zM12 26h3v1h-3zM21 26h6v1h-6z';

function HubQrCodeSvg({ className = 'w-full h-full', ariaLabel = 'hub.cycline.top 二维码' }: { className?: string; ariaLabel?: string }) {
  return (
    <svg
      viewBox="0 0 29 29"
      shapeRendering="crispEdges"
      aria-label={ariaLabel}
      className={`${className} block select-none`}
    >
      <rect width="29" height="29" fill="#FFFFFF" />
      <path d={HUB_QR_SVG_PATH} fill="#111214" />
    </svg>
  );
}

function EditorialRadarSvg({
  report,
  lockedForFree,
  darkPoster = false,
  compactLabels = false,
  isEn = false,
}: {
  report: HexagonReport;
  lockedForFree: boolean;
  darkPoster?: boolean;
  compactLabels?: boolean;
  isEn?: boolean;
}) {
  const cx = 160;
  const cy = 158;
  const radius = 90;
  const dims = report.dimensions;
  const angles = dims.map((_, i) => -Math.PI / 2 + (i * 2 * Math.PI) / 6);

  const pt = (r: number, idx: number) => {
    const a = angles[idx];
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)] as const;
  };

  const ringPolygons = [0.25, 0.5, 0.75, 1.0].map((frac) =>
    angles.map((_, i) => pt(radius * frac, i).join(',')).join(' ')
  );
  const medianPoly = angles.map((_, i) => pt(radius * 0.635, i).join(',')).join(' ');
  const userPoly = dims
    .map((d, i) => pt((radius * d.score) / 100, i).join(','))
    .join(' ');

  const gridStroke = darkPoster ? '#2A2D34' : '#E2E0D8';
  const medianStroke = darkPoster ? '#525660' : '#C5C2B8';
  const accentStroke = darkPoster ? '#E85A2A' : '#D94E1F';
  const accentFill = darkPoster ? 'rgba(232, 90, 42, 0.22)' : 'rgba(217, 78, 31, 0.14)';
  const vertexFill = darkPoster ? '#E85A2A' : '#111214';
  const vertexStroke = darkPoster ? '#131417' : '#F8F7F3';
  const labelFill = darkPoster ? '#ECEEF2' : '#111214';
  const subLabelFill = darkPoster ? '#E85A2A' : '#D94E1F';
  const mutedSubFill = darkPoster ? '#7C818C' : '#8C9099';

  const svgViewBox = isEn
    ? compactLabels
      ? '-46 0 412 318'
      : '-60 0 440 318'
    : '-26 0 372 318';

  return (
    <svg viewBox={svgViewBox} className={`w-full ${isEn && !compactLabels ? 'max-w-[392px]' : 'max-w-[356px]'} mx-auto select-none`}>
      {ringPolygons.map((points, idx) => (
        <polygon
          key={idx}
          points={points}
          fill="none"
          stroke={gridStroke}
          strokeWidth={idx === 3 ? 1.1 : 0.75}
        />
      ))}

      {angles.map((_, i) => {
        const [x, y] = pt(radius, i);
        return <line key={i} x1={cx} y1={cy} x2={x} y2={y} stroke={gridStroke} strokeWidth={0.75} />;
      })}

      {/* National median dashed reference */}
      <polygon
        points={medianPoly}
        fill="none"
        stroke={medianStroke}
        strokeDasharray="3 3"
        strokeWidth={0.95}
      />

      {/* Athlete polygon */}
      <polygon
        points={userPoly}
        fill={accentFill}
        stroke={accentStroke}
        strokeWidth={2}
        strokeLinejoin="round"
      />

      {dims.map((d, i) => {
        const locked = lockedForFree && !FREE_VISIBLE_KEYS.has(d.key);
        const [vx, vy] = pt((radius * d.score) / 100, i);
        const a = angles[i];
        const cosA = Math.cos(a);
        const sinA = Math.sin(a);
        const isRight = cosA > 0.2;
        const isLeft = cosA < -0.2;
        const anchor: 'start' | 'end' | 'middle' = isRight ? 'start' : isLeft ? 'end' : 'middle';
        const lx = isRight
          ? cx + (radius + (compactLabels ? 12 : 14)) * cosA
          : isLeft
            ? cx + (radius + (compactLabels ? 12 : 14)) * cosA
            : cx;
        const ly =
          !isRight && !isLeft
            ? sinA < 0
              ? cy - radius - 22
              : cy + radius + 16
            : cy + (radius + 10) * sinA;
        const topPct = Math.max(1, Math.round(100 - d.percentile));
        const highlightTop = !locked && topPct <= 15;
        const subLabel = locked ? 'PRO' : `Top ${topPct}%`;
        return (
          <g key={d.key}>
            <circle
              cx={vx}
              cy={vy}
              r={3.5}
              fill={locked ? medianStroke : vertexFill}
              stroke={vertexStroke}
              strokeWidth={1.4}
            />
            <text x={lx} y={ly - 2} textAnchor={anchor} fill={labelFill} fontSize={isEn && !compactLabels ? '10.8' : '11.5'} fontWeight="600">
              {getRadarAxisLabel(d, isEn, compactLabels)}
            </text>
            <text
              x={lx}
              y={ly + 11}
              textAnchor={anchor}
              fill={locked ? mutedSubFill : highlightTop ? subLabelFill : mutedSubFill}
              fontSize="9.5"
              fontWeight={highlightTop ? '600' : '400'}
            >
              {subLabel}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export function HexagonRadarView({
  profile,
  activityCount = 0,
  hasConnectedSource = false,
  syncingReal = false,
  onSyncYearData,
  syncFeedback = null,
  onDismissSyncFeedback,
  onGoConnections,
  onJumpToWorkoutsByTags,
  onOpenAiCoach,
  onOpenPro,
}: HexagonRadarViewProps) {
  const { locale, isEn, pick } = useI18n();
  const [gender, setGender] = useState<'ALL' | 'M' | 'F'>(profile.gender);
  const [weightBand, setWeightBand] = useState<'ALL' | '<55' | '55-65' | '65-75' | '75+'>('ALL');
  const [ageGroup, setAgeGroup] = useState<'ALL' | '18-29' | '30-39' | '40-49' | '50+'>('ALL');
  const province = '全国';

  const genderFilterOptions = useMemo(
    () =>
      isEn
        ? ([
            { value: 'ALL', label: 'All Genders', shortLabel: 'All' },
            { value: 'F', label: 'Women' },
            { value: 'M', label: 'Men' },
          ] as const)
        : GENDER_FILTER_OPTIONS,
    [isEn]
  );

  const weightFilterOptions = useMemo(
    () =>
      isEn
        ? ([
            { value: 'ALL', label: 'All Weights', shortLabel: 'All' },
            { value: '<55', label: '<55 kg' },
            { value: '55-65', label: '55–65 kg' },
            { value: '65-75', label: '65–75 kg' },
            { value: '75+', label: '75+ kg' },
          ] as const)
        : WEIGHT_FILTER_OPTIONS,
    [isEn]
  );

  const ageFilterOptions = useMemo(
    () =>
      isEn
        ? ([
            { value: 'ALL', label: 'All Ages', shortLabel: 'All' },
            { value: '18-29', label: '18–29' },
            { value: '30-39', label: '30–39' },
            { value: '40-49', label: '40–49' },
            { value: '50+', label: '50+' },
          ] as const)
        : AGE_FILTER_OPTIONS,
    [isEn]
  );
  const initialCached = useMemo(
    () =>
      offlineCache.readRadarSync(profile.id, {
        gender: profile.gender,
        weightBand: 'ALL',
        ageGroup: 'ALL',
        province: '全国',
      }),
    [profile.id, profile.gender]
  );
  const [report, setReport] = useState<HexagonReport | null>(() => initialCached?.report || null);
  const [loading, setLoading] = useState(!initialCached?.report);
  const [refreshingBg, setRefreshingBg] = useState(false);
  const posterDialogTitleId = useId();
  const [posterModalOpen, setPosterModalOpen] = useState(false);
  const [posterFormat, setPosterFormat] = useState<'xhs' | 'wechat' | 'strava'>('xhs');
  const [posterTheme, setPosterTheme] = useState<'light' | 'dark'>('light');
  const [quoteIdx, setQuoteIdx] = useState<number | null>(null);
  const [proIncludeQr, setProIncludeQr] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [copyState, setCopyState] = useState<'idle' | 'copying' | 'copied' | 'fallback'>('idle');
  const [posterRender, setPosterRender] = useState<{ sig: string; url: string } | null>(null);
  const [posterAvailWidth, setPosterAvailWidth] = useState<number>(() =>
    typeof window !== 'undefined'
      ? Math.max(260, Math.min(720, Math.round(window.innerWidth * 0.94)) - (window.innerWidth >= 640 ? 48 : 32))
      : 0
  );
  const posterDialogRef = useRef<HTMLDialogElement>(null);
  const posterRef = useRef<HTMLDivElement>(null);
  const posterViewportRef = useRef<HTMLDivElement>(null);
  const lastLongPressTrackRef = useRef<{ sig: string; at: number } | null>(null);

  const closePosterModal = useCallback(() => {
    setPosterModalOpen(false);
  }, []);

  const openPosterModal = (surface: string) => {
    analytics.track('poster_modal_open', {
      surface,
      lockedForFree: Boolean(report?.lockedForFree),
    });
    setPosterModalOpen(true);
  };

  const isTouchDevice = useMemo(() => {
    if (typeof window === 'undefined') return false;
    return (
      window.matchMedia?.('(pointer: coarse)').matches ||
      /MicroMessenger|iPhone|iPad|iPod|Android|Mobile/i.test(navigator.userAgent || '')
    );
  }, []);

  useEffect(() => {
    let active = true;
    const cohort = { gender, weightBand, ageGroup, province };
    const cached = offlineCache.readRadarSync(profile.id, cohort);
    if (cached?.report) {
      setReport(cached.report);
      setLoading(false);
      setRefreshingBg(true);
    } else {
      setLoading(true);
    }

    apiClient
      .getHexagonReport(cohort, false)
      .then((res) => {
        if (!active) return;
        setReport(res.report);
        offlineCache.saveRadar(profile.id, cohort, res.report);
      })
      .catch(() => {
        // Offline / flaky network: keep displaying cached report seamlessly
      })
      .finally(() => {
        if (active) {
          setLoading(false);
          setRefreshingBg(false);
        }
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile.id, gender, weightBand, ageGroup, province, profile.membership, profile.ftp, profile.weightKg, activityCount]);

  const handleJumpToAiCoach = () => {
    if (!report) return;
    analytics.track('radar_jump_ai_coach', {
      limiter: report.limiter.key,
      lockedForFree: Boolean(report.lockedForFree),
    });
    onOpenAiCoach?.(report.limiter.key);
  };

  const renderPosterDataUrl = async (): Promise<string | null> => {
    if (!posterRef.current) return null;
    const spec = POSTER_SPECS[posterFormat];
    if ((document as any).fonts?.ready) {
      try {
        await (document as any).fonts.ready;
      } catch {
        // ignore
      }
    }
    return toPng(posterRef.current, {
      width: spec.w,
      height: spec.h,
      pixelRatio: 2,
      cacheBust: true,
      backgroundColor: posterTheme === 'dark' ? '#131417' : '#F8F7F3',
    });
  };

  useEffect(() => {
    const dialog = posterDialogRef.current;
    if (!dialog) return;
    if (posterModalOpen && !dialog.open) dialog.showModal();
    else if (!posterModalOpen && dialog.open) dialog.close();
  }, [posterModalOpen, Boolean(report)]);

  useEffect(() => {
    const dialog = posterDialogRef.current;
    if (!dialog || !posterModalOpen || 'closedBy' in HTMLDialogElement.prototype) return;
    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) closePosterModal();
    };
    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, [posterModalOpen, closePosterModal]);

  useEffect(() => {
    if (!posterModalOpen) return;
    const el = posterViewportRef.current;
    if (!el) return;
    const updateWidth = () => {
      const next = el.clientWidth;
      if (next > 0) setPosterAvailWidth(next);
    };
    updateWidth();
    const rafId = window.requestAnimationFrame(updateWidth);
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateWidth);
      return () => {
        window.cancelAnimationFrame(rafId);
        window.removeEventListener('resize', updateWidth);
      };
    }
    const ro = new ResizeObserver(() => updateWidth());
    ro.observe(el);
    return () => {
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [posterModalOpen, loading, Boolean(report)]);

  const showQrWatermark = report ? (report.lockedForFree ? true : proIncludeQr) : true;

  const posterSignature = useMemo(() => {
    if (!report) return '';
    const dimsSig = report.dimensions.map((d) => `${d.key}:${d.score}:${d.percentile}`).join('|');
    const modeTag = report.lockedForFree ? 'free_qr_v5' : proIncludeQr ? 'pro_qr_v5' : 'pro_clean_v5';
    return `${modeTag}_${locale}_${posterFormat}_${posterTheme}_${quoteIdx ?? 0}_${province}_${profile.nickname}_${report.overallScore}_${report.overallPercentile}_${report.riderTypeEn}_${dimsSig}`;
  }, [report, proIncludeQr, locale, posterFormat, posterTheme, quoteIdx, province, profile.nickname]);

  const posterDataUrl = posterRender?.sig === posterSignature ? posterRender.url : null;

  // Pre-render a real PNG <img> overlay when the poster dialog is open so mobile/WeChat
  // riders can directly long-press the card to save to Photos, and desktop riders can right-click copy!
  // Uses IndexedDB PNG cache so reopening doesn't re-run html-to-image canvas rendering.
  useEffect(() => {
    if (!posterModalOpen || !report || !posterSignature) return;
    let cancelled = false;
    let timer: number | undefined;

    offlineCache.readPosterPng(profile.id, posterSignature).then((cachedPng) => {
      if (cancelled) return;
      if (cachedPng) {
        setPosterRender({ sig: posterSignature, url: cachedPng });
        return;
      }
      timer = window.setTimeout(() => {
        renderPosterDataUrl()
          .then((url) => {
            if (!cancelled && url) {
              setPosterRender({ sig: posterSignature, url });
              offlineCache.savePosterPng(profile.id, posterSignature, url);
            }
          })
          .catch(() => {});
      }, 120);
    });

    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [posterModalOpen, posterSignature, profile.id]);

  const handleCopyPoster = async () => {
    analytics.track('poster_copy_click', {
      format: posterFormat,
      theme: posterTheme,
      lockedForFree: Boolean(report?.lockedForFree),
      watermarked: showQrWatermark,
    });
    if (!posterRef.current) return;
    setCopyState('copying');
    try {
      const getPngBlob = async (): Promise<Blob> => {
        const url = posterDataUrl || (await renderPosterDataUrl());
        if (!url) throw new Error(pick('无法生成卡片图片', 'Unable to generate card image'));
        if (!posterDataUrl) setPosterRender({ sig: posterSignature, url });
        const resp = await fetch(url);
        return resp.blob();
      };

      const ClipboardItemCtor = (window as any).ClipboardItem;
      if (navigator.clipboard?.write && ClipboardItemCtor) {
        // Pass Promise<Blob> directly inside click handler so Safari preserves user gesture!
        const item = new ClipboardItemCtor({ 'image/png': getPngBlob() });
        await navigator.clipboard.write([item]);
        setCopyState('copied');
        window.setTimeout(() => setCopyState('idle'), 2600);
        return;
      }
      throw new Error('clipboard_unsupported');
    } catch {
      // Fallback: download PNG so the user still gets the image cleanly
      setCopyState('fallback');
      await handleExportPoster();
      window.setTimeout(() => setCopyState('idle'), 3000);
    }
  };

  const handlePosterLongPressSave = () => {
    const now = Date.now();
    const prev = lastLongPressTrackRef.current;
    if (prev && prev.sig === posterSignature && now - prev.at < 2500) return;
    lastLongPressTrackRef.current = { sig: posterSignature, at: now };
    analytics.track('poster_longpress_save', {
      format: posterFormat,
      theme: posterTheme,
      lockedForFree: Boolean(report?.lockedForFree),
      watermarked: showQrWatermark,
    });
  };

  const handleExportPoster = async () => {
    analytics.track('poster_download_click', {
      format: posterFormat,
      theme: posterTheme,
      lockedForFree: Boolean(report?.lockedForFree),
      watermarked: showQrWatermark,
    });
    if (!posterRef.current) return;
    setExporting(true);
    try {
      const dataUrl = posterDataUrl || (await renderPosterDataUrl());
      if (!dataUrl) return;
      if (!posterDataUrl) setPosterRender({ sig: posterSignature, url: dataUrl });
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = isEn
        ? `CyclingHub_PowerCard_${posterFormat}_${posterTheme}${showQrWatermark ? '_qr' : ''}.png`
        : `CyclingHub_战力成就卡_${posterFormat}_${posterTheme}${showQrWatermark ? '_qr' : ''}.png`;
      a.click();
    } finally {
      setExporting(false);
    }
  };

  if (loading && !report) {
    return (
      <div className="skeleton-surface space-y-5" aria-busy="true" inert aria-hidden="true">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-6 bg-white rounded-[20px] p-6 space-y-5">
            <div className="flex items-center justify-between">
              <div className="skeleton-block h-7 w-40" />
              <div className="skeleton-block h-8 w-24" />
            </div>
            <div className="skeleton-block h-64 w-64 rounded-full mx-auto" />
            <div className="skeleton-block h-12 w-full rounded-xl" />
          </div>
          <div className="lg:col-span-6 bg-white rounded-[20px] p-6 space-y-4">
            <div className="skeleton-block h-6 w-28" />
            {Array.from({ length: 6 }, (_, idx) => (
              <div key={idx} className="space-y-2 pt-1">
                <div className="flex justify-between">
                  <div className="skeleton-block h-3.5 w-24" />
                  <div className="skeleton-block h-3.5 w-20" />
                </div>
                <div className="skeleton-block h-1.5 w-full rounded-full" />
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }
  if (!report) return null;

  const isLocked = report.lockedForFree;
  const overallGrade = scoreToGrade(report.overallScore);
  const coarsePctBand = `${Math.max(10, Math.floor(report.overallPercentile / 10) * 10)}–${Math.min(
    95,
    Math.ceil(report.overallPercentile / 10) * 10
  )}%`;
  const displayRiderType = translateRiderType(report.riderType, report.riderTypeEn, locale);
  const displayStrengthLabel = isEn
    ? getDimensionLabel(report.strength.key, 'en', false)
    : report.strength.label;
  const displayLimiterLabel = isEn
    ? getDimensionLabel(report.limiter.key, 'en', false)
    : report.limiter.label;
  const hasCohortFilter = gender !== 'ALL' || weightBand !== 'ALL' || ageGroup !== 'ALL';
  const cohortLabelEn = formatCohortLabelEn({ gender, weightBand, ageGroup, province });
  const comparePrefix = isEn
    ? hasCohortFilter
      ? `Ahead of ${cohortLabelEn}`
      : `Ahead of ${translateCohortProvince(province, 'en')}`
    : `超越${province}`;
  const posterComparePrefix = isEn
    ? hasCohortFilter
      ? `Ahead of ${cohortLabelEn}`
      : 'Ahead of All'
    : `超越${province}`;
  const achievements = getCardAchievements(report, isLocked, isEn);
  const archetypeQuotes = getQuotesForReport(report, isEn);
  const activeQuoteIdx = quoteIdx ?? 0;
  const activeQuote = archetypeQuotes[activeQuoteIdx % archetypeQuotes.length];
  const stravaExcludedCount = report.benchmarkMeta?.stravaExcludedCount ?? 0;
  const empiricalSampleN = report.benchmarkMeta?.empiricalSampleN ?? 0;
  const transparencyText = isEn
    ? `Strava-derived rides are strictly excluded from all anonymous cohort benchmarks${
        empiricalSampleN > 0
          ? ` (${empiricalSampleN.toLocaleString()} peer samples${
              stravaExcludedCount > 0
                ? ` · ${stravaExcludedCount} Strava ${stravaExcludedCount === 1 ? 'ride' : 'rides'} excluded`
                : ''
            }).`
          : '.'
      }`
    : report.benchmarkMeta?.transparencyNote ||
      '匿名人群基准已严格排除所有 Strava 来源骑行数据，仅使用直连与本地 .FIT 样本。';
  const isDarkPoster = posterTheme === 'dark';
  const posterSpec = POSTER_SPECS[posterFormat];
  const posterScale =
    posterAvailWidth > 0 ? Math.min(1, posterAvailWidth / posterSpec.w) : 1;
  const scaledPosterW = Math.round(posterSpec.w * posterScale);
  const scaledPosterH = Math.round(posterSpec.h * posterScale);

  const renderPosterAttributeBars = (layout: 'grid2x3' | 'stack6') => (
    <div
      className={
        layout === 'stack6'
          ? 'space-y-2.5'
          : 'grid grid-cols-2 gap-x-4 gap-y-2'
      }
    >
      {report.dimensions.map((d) => {
        const dimLocked = isLocked && !FREE_VISIBLE_KEYS.has(d.key);
        const grade = scoreToGrade(d.score);
        const fillWidth = Math.max(12, Math.min(100, Math.round(d.score)));
        const isTopTier = !dimLocked && (grade === 'S+' || grade === 'S');
        return (
          <div key={d.key} className="space-y-1">
            <div className="flex items-center justify-between text-[11px] leading-none gap-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="font-semibold truncate">
                  {isEn ? getDimensionLabel(d.key, 'en', true) : d.shortLabel}
                </span>
                {!dimLocked && (
                  <span
                    className={`px-1 py-[1px] text-[9px] font-semibold leading-none rounded-xs border num-tabular ${
                      isTopTier
                        ? isDarkPoster
                          ? 'border-[#E85A2A]/60 text-[#E85A2A] bg-[#E85A2A]/10'
                          : 'border-[#D94E1F]/40 text-[#D94E1F] bg-[#D94E1F]/5'
                        : isDarkPoster
                          ? 'border-[#323640] text-[#A0A5B1]'
                          : 'border-[#D4D1C7] text-[#5E626B]'
                    }`}
                  >
                    {grade}
                  </span>
                )}
              </div>
              {dimLocked ? (
                <span
                  className={`text-[9.5px] font-semibold tracking-wider uppercase num-tabular ${
                    isDarkPoster ? 'text-[#6B7280]' : 'text-[#9A978D]'
                  }`}
                >
                  PRO
                </span>
              ) : (
                <span className="font-bold num-tabular">
                  {Math.round(d.score)}
                </span>
              )}
            </div>
            <div
              className={`h-[3.5px] rounded-full overflow-hidden ${
                isDarkPoster ? 'bg-[#252830]' : 'bg-[#E6E4DC]'
              }`}
            >
              <div
                className={`h-full rounded-full ${
                  dimLocked
                    ? isDarkPoster
                      ? 'bg-[#353944] w-1/2'
                      : 'bg-[#D5D2C8] w-1/2'
                    : isDarkPoster
                      ? 'bg-[#E85A2A]'
                      : 'bg-[#D94E1F]'
                }`}
                style={dimLocked ? undefined : { width: `${fillWidth}%` }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );

  const renderPosterAchievements = (align: 'center' | 'start' = 'center') => (
    <div
      className={`flex items-center ${
        align === 'start' ? 'justify-start' : 'justify-center'
      } gap-1.5 flex-wrap`}
    >
      {achievements.map((badge, idx) => (
        <div key={badge} className="inline-flex items-center gap-1.5">
          {idx > 0 && (
            <span className={isDarkPoster ? 'text-[#4B505C]' : 'text-[#C5C2B8]'}>·</span>
          )}
          <span
            className={`px-2 py-0.5 rounded-sm border text-[10px] leading-tight font-medium ${
              isDarkPoster
                ? 'bg-[#1B1D22] border-[#2E323C] text-[#D1D5DB]'
                : 'bg-white/80 border-[#DCD9D0] text-[#3A3D45]'
            }`}
          >
            {badge}
          </span>
        </div>
      ))}
    </div>
  );

  return (
    <div className="space-y-6">
      {/* Compact Swiss Editorial Cohort Filter Pills + Sync / Pro Actions */}
      <section className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap text-xs">
          <SwissFilterDropdown
            label={pick('性别', 'Gender')}
            value={gender}
            defaultValue="ALL"
            options={genderFilterOptions}
            onChange={(next) => {
              analytics.track('radar_cohort_change', { dimension: 'gender', value: next });
              setGender(next);
            }}
          />
          <SwissFilterDropdown
            label={pick('体重', 'Weight')}
            value={weightBand}
            defaultValue="ALL"
            options={weightFilterOptions}
            onChange={(next) => {
              analytics.track('radar_cohort_change', { dimension: 'weightBand', value: next });
              setWeightBand(next);
            }}
          />
          <SwissFilterDropdown
            label={pick('年龄', 'Age')}
            value={ageGroup}
            defaultValue="ALL"
            options={ageFilterOptions}
            align="right"
            onChange={(next) => {
              analytics.track('radar_cohort_change', { dimension: 'ageGroup', value: next });
              setAgeGroup(next);
            }}
          />
          {hasCohortFilter && (
            <button
              type="button"
              onClick={() => {
                analytics.track('radar_cohort_reset');
                setGender('ALL');
                setWeightBand('ALL');
                setAgeGroup('ALL');
              }}
              className="h-9 px-2.5 rounded-[9px] text-xs text-[#71717A] hover:text-[#18181B] transition-colors"
            >
              {pick('重置全人群', 'Reset Filters')}
            </button>
          )}
        </div>

        <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0">
          {refreshingBg && !syncingReal && (
            <span className="text-[11px] text-[#A1A1AA]">{pick('校验中…', 'Checking…')}</span>
          )}
          <button
            type="button"
            onClick={() => openPosterModal('radar_top_bar')}
            className="h-9 px-3.5 rounded-[10px] bg-white hover:bg-[#FAF9F6] border border-[#E7E5DF] text-xs font-medium text-[#18181B] inline-flex items-center gap-1.5 shadow-[0_1px_2px_rgba(17,18,20,0.03)] active:scale-[0.98] transition-all touch-manipulation"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="text-[#D94E1F] shrink-0">
              <rect x="2.75" y="1.75" width="10.5" height="12.5" rx="2.25" stroke="currentColor" strokeWidth="1.45" />
              <path d="M8 5L10.35 6.35V9.05L8 10.4L5.65 9.05V6.35L8 5Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
            </svg>
            <span>{pick('生成战力卡', 'Share Card')}</span>
          </button>
          {hasConnectedSource && onSyncYearData && (
            <button
              type="button"
              disabled={syncingReal}
              onClick={onSyncYearData}
              className="h-9 px-3.5 rounded-[10px] bg-white hover:bg-[#FAF9F6] border border-[#E7E5DF] text-xs font-medium text-[#52525B] hover:text-[#18181B] shadow-[0_1px_2px_rgba(17,18,20,0.03)] active:scale-[0.98] transition-all disabled:opacity-50 touch-manipulation"
            >
              {syncingReal ? pick('同步中…', 'Syncing…') : pick('刷新峰值', 'Refresh Peaks')}
            </button>
          )}
          {isLocked && (
            <button
              type="button"
              onClick={() => onOpenPro('radar_banner')}
              className="btn-primary h-9 px-3.5 rounded-[10px] text-xs font-medium touch-manipulation"
            >
              {pick('Pro 6 维分位', 'Unlock 6-Axis Pro')}
            </button>
          )}
        </div>
      </section>

      {syncFeedback && (
        <div
          className={`px-4 py-3 rounded-[14px] text-xs leading-relaxed flex items-start justify-between gap-2.5 ${
            syncFeedback.tone === 'err'
              ? 'bg-[#FEF2F2] text-[#991B1B]'
              : syncFeedback.tone === 'warn'
                ? 'bg-white text-[#52525B]'
                : 'bg-white text-[#52525B]'
          }`}
        >
          <div className="flex items-start gap-2 min-w-0">
            <span
              className={`w-1.5 h-1.5 rounded-full mt-1.5 shrink-0 ${
                syncFeedback.tone === 'err'
                  ? 'bg-[#DC2626]'
                  : syncFeedback.tone === 'warn'
                    ? 'bg-[#D94E1F]'
                    : 'bg-[#16A34A]'
              }`}
            />
            <span>
              {syncFeedback.text}
              {syncFeedback.actionLabel && onGoConnections && (
                <button
                  type="button"
                  onClick={onGoConnections}
                  className="ml-1.5 font-semibold text-[#D94E1F] hover:underline"
                >
                  {syncFeedback.actionLabel} →
                </button>
              )}
            </span>
          </div>
          {onDismissSyncFeedback && (
            <button
              type="button"
              onClick={onDismissSyncFeedback}
              aria-label={pick('关闭同步提示', 'Dismiss sync notice')}
              className="text-[#A1A1AA] hover:text-[#52525B] shrink-0 px-1"
            >
              ×
            </button>
          )}
        </div>
      )}

      {/* Main 2-Column Borderless Gallery Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Pure White Hexagon Radar Sheet */}
        <div className="lg:col-span-6 bg-white rounded-[20px] p-6 sm:p-8 flex flex-col justify-between space-y-5">
          <div className="flex items-baseline justify-between gap-3 flex-wrap">
            <div className="flex items-baseline gap-2.5">
              <h1 className="font-editorial text-2xl sm:text-[26px] font-bold text-[#18181B]">
                {displayRiderType}
              </h1>
              <span className="text-xs font-semibold text-[#A1A1AA] num-tabular">
                RANK {overallGrade} · {Math.round(report.overallScore)}
              </span>
            </div>
            <div className="flex items-baseline gap-1.5 text-right flex-wrap justify-end">
              <span className="text-xs text-[#71717A]">{comparePrefix}</span>
              <span className="text-2xl sm:text-4xl font-bold text-[#18181B] num-tabular leading-none">
                {isLocked ? coarsePctBand : `${report.overallPercentile}%`}
              </span>
            </div>
          </div>

          <EditorialRadarSvg report={report} lockedForFree={isLocked} isEn={isEn} />

          <div className="pt-4 border-t border-[#F2F2EE] space-y-2.5">
            <p className="text-[13px] text-[#71717A] leading-relaxed">
              {getLocalizedRiderSummary(report, displayRiderType, isEn)}
            </p>
            <p className="text-[11px] text-[#A1A1AA] leading-relaxed">
              {transparencyText}
            </p>
          </div>
        </div>

        {/* Right: Clean 6-Row Swiss Metric Table + On-Demand AI Diagnosis */}
        <div className="lg:col-span-6 space-y-6">
          <div className="bg-white rounded-[20px] p-6 sm:p-8 space-y-5">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-[#18181B]">{pick('六维分项', 'Power Profile Axes')}</h2>
              <span className="text-xs text-[#A1A1AA] num-tabular">CP5s – CP60m</span>
            </div>

            <div className="space-y-4">
              {report.dimensions.map((d) => {
                const dimLocked = isLocked && !FREE_VISIBLE_KEYS.has(d.key);
                const isLimiter = d.key === report.limiter.key;
                const isStrength = !dimLocked && d.key === report.strength.key && !isLimiter;
                const confBadge = getConfidenceBadge(d.confidence, isEn);
                return (
                  <div key={d.key} className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-medium text-[#18181B]">
                          {isEn ? getDimensionLabel(d.key, 'en', true) : d.shortLabel}
                        </span>
                        <span className="text-[#A1A1AA] truncate hidden sm:inline">
                          {isEn ? getDimensionLabel(d.key, 'en', false) : d.label}
                        </span>
                        {isLimiter && (
                          <span className="inline-flex items-center gap-1 text-[11px] text-[#D94E1F] font-medium shrink-0">
                            <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F]" />
                            {pick('短板', 'Limiter')}
                          </span>
                        )}
                        {isStrength && (
                          <span className="inline-flex items-center gap-1 text-[11px] text-[#15803D] font-medium shrink-0">
                            <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E]" />
                            {pick('优势', 'Strength')}
                          </span>
                        )}
                        {!dimLocked && d.confidence && (
                          <span
                            className={`px-1.5 py-[1px] rounded text-[10px] font-medium shrink-0 hidden sm:inline-flex ${confBadge.cls}`}
                          >
                            {confBadge.label}
                          </span>
                        )}
                      </div>

                      {dimLocked ? (
                        <button
                          type="button"
                          onClick={() => onOpenPro('radar_dim_lock')}
                          className="text-[11px] text-[#D94E1F] hover:underline font-medium shrink-0"
                        >
                          {pick('Pro 解锁分位', 'Unlock with Pro')}
                        </button>
                      ) : (
                        <div className="flex items-center gap-3 shrink-0 num-tabular">
                          <span className="text-[#A1A1AA]">
                            {isEn ? `Beats ${d.percentile}%` : `高于 ${d.percentile}%`}
                          </span>
                          <span className="font-semibold text-[#18181B] w-20 text-right">
                            {d.rawValue} <span className="font-normal text-[#A1A1AA]">{d.rawUnit}</span>
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="h-1.5 rounded-full bg-[#F1F1ED] overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${
                          dimLocked
                            ? 'bg-[#DCDCD6] w-1/2'
                            : isLimiter
                              ? 'bg-[#D94E1F]'
                              : 'bg-[#52555E]'
                        }`}
                        style={dimLocked ? undefined : { width: `${d.percentile}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Strength & Limiter Action Row */}
            <div className="pt-5 border-t border-[#F2F2EE] flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-x-4 gap-y-1.5 flex-wrap text-xs text-[#71717A]">
                <div className="flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E]" />
                  <span>
                    {pick('核心优势：', 'Strength: ')}
                    <strong className="text-[#18181B] font-semibold">{displayStrengthLabel}</strong>
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F]" />
                  <span>
                    {pick('第一短板：', 'Limiter: ')}
                    <strong className="text-[#18181B] font-semibold">{displayLimiterLabel}</strong>
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onJumpToWorkoutsByTags(report.limiter.recommendedTags)}
                className="btn-primary px-4 py-2 rounded-[10px] text-xs font-medium shrink-0"
              >
                {pick('去练补强课表 →', 'Train Limiter →')}
              </button>
            </div>
          </div>

          {/* AI Coach 4-Week Limiter Prescription Entry — jumps straight into AI Coach */}
          <div className="bg-white rounded-[20px] p-6 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="space-y-0.5 min-w-0">
                <span className="text-sm font-semibold text-[#18181B]">{pick('AI 4 周补强方案', 'AI 4-Week Limiter Block')}</span>
                <p className="text-xs text-[#71717A] leading-relaxed">
                  {pick(
                    `已定位第一短板「${displayLimiterLabel}」，前往 AI 教练结合近 90 天训练量定制 4 周结构化补强课表并一键排入日历`,
                    `Primary limiter detected: ${displayLimiterLabel}. Open AI Coach to build a 4-week structured block matched to your last 90 days and add it to your calendar.`
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={handleJumpToAiCoach}
                className="btn-surface h-8.5 px-3.5 rounded-[9px] text-xs font-medium shrink-0 touch-manipulation"
              >
                {pick('去 AI 教练 →', 'Open AI Coach →')}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Multi-Period CP & Aerobic Efficiency Progress Comparison */}
      <ProgressCompareSection
        userId={profile.id}
        refreshKey={activityCount}
        hasConnectedSource={hasConnectedSource}
        syncingReal={syncingReal}
        onSyncYearData={onSyncYearData}
      />

      {/* On-Demand Achievement Card Modal (<dialog>) */}
      <dialog
        ref={posterDialogRef}
        aria-labelledby={posterDialogTitleId}
        {...({ closedby: 'any' } as any)}
        onCancel={(e) => {
          e.preventDefault();
          closePosterModal();
        }}
        onClose={() => {
          if (posterModalOpen) setPosterModalOpen(false);
        }}
        className="m-auto w-[min(94vw,45rem)] max-h-[92dvh] rounded-[24px] border-0 bg-white p-0 text-[#18181B] shadow-[0_24px_64px_rgba(17,18,20,0.22)] overflow-hidden"
      >
        <div className="flex flex-col max-h-[92dvh]">
          <div className="px-5 sm:px-6 py-3.5 border-b border-[#F2F2EE] bg-white shrink-0 space-y-2.5 sm:space-y-0 sm:flex sm:items-center sm:justify-between sm:gap-3">
            <div className="flex items-center justify-between gap-2.5">
              <div className="flex items-center gap-2.5 min-w-0">
                <h1 id={posterDialogTitleId} className="text-base font-semibold text-[#18181B] tracking-tight shrink-0">
                  {pick('战力成就卡', 'Power Profile Card')}
                </h1>
                {isLocked ? (
                  <button
                    type="button"
                    onClick={() => {
                      analytics.track('poster_watermark_remove_click', {
                        format: posterFormat,
                        theme: posterTheme,
                        lockedForFree: true,
                      });
                      closePosterModal();
                      onOpenPro('radar_poster_watermark_lock');
                    }}
                    className="text-xs text-[#D94E1F] hover:underline font-medium truncate"
                  >
                    {pick('解锁 6 维数值 & 去水印 · Pro', 'Unlock 6-Axis & No Watermark · Pro')}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      const next = !proIncludeQr;
                      analytics.track('poster_watermark_remove_click', {
                        format: posterFormat,
                        theme: posterTheme,
                        lockedForFree: false,
                        includeQr: next,
                      });
                      setProIncludeQr(next);
                    }}
                    className={`px-2.5 py-1 rounded-lg text-[11px] shrink-0 ${
                      proIncludeQr ? 'chip-selected' : 'chip-selectable'
                    }`}
                  >
                    {proIncludeQr ? pick('已附分享码', 'QR Code On') : pick('纯净无水印', 'Clean · No Watermark')}
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={closePosterModal}
                aria-label={pick('关闭战力卡弹窗', 'Close power card modal')}
                className="sm:hidden w-8 h-8 rounded-lg inline-flex items-center justify-center text-[#A1A1AA] hover:text-[#18181B] hover:bg-[#F5F5F2] transition-colors shrink-0"
              >
                ✕
              </button>
            </div>

            <div className="flex items-center justify-between sm:justify-end gap-2">
              <div className="flex items-center gap-2 flex-wrap">
                <div className="segmented-track inline-flex rounded-[9px] p-[3px] text-xs num-tabular gap-0.5">
                  {(
                    [
                      ['xhs', '3:4'],
                      ['wechat', '1:1'],
                      ['strava', '16:9'],
                    ] as const
                  ).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => {
                        analytics.track('poster_format_switch', { format: k });
                        setPosterFormat(k);
                      }}
                      className={`px-2.5 py-1 rounded-[7px] transition-all ${
                        posterFormat === k
                          ? 'segmented-btn-active'
                          : 'text-[#71717A] hover:text-[#18181B]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="segmented-track inline-flex rounded-[9px] p-[3px] text-xs gap-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      analytics.track('poster_theme_switch', { theme: 'light' });
                      setPosterTheme('light');
                    }}
                    className={`px-2.5 py-1 rounded-[7px] transition-all ${
                      !isDarkPoster ? 'segmented-btn-active' : 'text-[#71717A]'
                    }`}
                  >
                    {pick('纸白', 'Paper')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      analytics.track('poster_theme_switch', { theme: 'dark' });
                      setPosterTheme('dark');
                    }}
                    className={`px-2.5 py-1 rounded-[7px] transition-all ${
                      isDarkPoster ? 'segmented-btn-active' : 'text-[#71717A]'
                    }`}
                  >
                    {pick('暗夜', 'Dark')}
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    const nextIdx = (activeQuoteIdx + 1) % archetypeQuotes.length;
                    analytics.track('poster_quote_shuffle', {
                      quoteIdx: nextIdx,
                      riderTypeEn: report.riderTypeEn,
                    });
                    setQuoteIdx(nextIdx);
                  }}
                  className="btn-surface h-8 px-2.5 rounded-[9px] text-xs"
                  title={pick('切换金句', 'Shuffle quote')}
                >
                  {pick('↻ 金句', '↻ Quote')}
                </button>
              </div>

              <button
                type="button"
                onClick={closePosterModal}
                aria-label={pick('关闭战力卡弹窗', 'Close power card modal')}
                className="hidden sm:inline-flex w-8 h-8 rounded-lg items-center justify-center text-[#A1A1AA] hover:text-[#18181B] hover:bg-[#F5F5F2] transition-colors shrink-0"
              >
                ✕
              </button>
            </div>
          </div>

          <div className="px-4 sm:px-6 py-4 sm:py-5 overflow-y-auto flex-1 bg-[#F7F7F5]">
            <div ref={posterViewportRef} className="w-full flex flex-col items-center justify-center">
              <div
                className="relative shrink-0 overflow-hidden rounded-xl shadow-[0_12px_36px_rgba(17,18,20,0.10)]"
                style={{ width: `${scaledPosterW}px`, height: `${scaledPosterH}px` }}
              >
                <div
                  style={
                    posterScale < 1
                      ? {
                          width: `${posterSpec.w}px`,
                          height: `${posterSpec.h}px`,
                          transform: `scale(${posterScale})`,
                          transformOrigin: 'top left',
                        }
                      : {
                          width: `${posterSpec.w}px`,
                          height: `${posterSpec.h}px`,
                        }
                  }
                >
                  <div
                    ref={posterRef}
                    style={{ width: `${posterSpec.w}px`, height: `${posterSpec.h}px` }}
                    className={`relative rounded-xl border flex flex-col justify-between overflow-hidden ${
                      posterFormat === 'strava' ? 'px-6 py-[18px]' : 'p-[22px]'
                    } ${
                      isDarkPoster
                        ? 'bg-[#131417] border-[#2A2D33] text-[#F3F4F6]'
                        : 'bg-[#F8F7F3] border-[#DFDDD4] text-[#111214]'
                    }`}
                  >
                    {/* Subtle Swiss precision corner registration ticks (+) */}
                    <div
                      aria-hidden="true"
                      className={`pointer-events-none absolute inset-2.5 border ${
                        isDarkPoster ? 'border-[#252830]' : 'border-[#E6E4DC]'
                      }`}
                    >
                      <span className={`absolute -top-1.5 -left-1 text-[10px] leading-none font-mono ${isDarkPoster ? 'text-[#525660]' : 'text-[#B4B1A6]'}`}>+</span>
                      <span className={`absolute -top-1.5 -right-1 text-[10px] leading-none font-mono ${isDarkPoster ? 'text-[#525660]' : 'text-[#B4B1A6]'}`}>+</span>
                      <span className={`absolute -bottom-1.5 -left-1 text-[10px] leading-none font-mono ${isDarkPoster ? 'text-[#525660]' : 'text-[#B4B1A6]'}`}>+</span>
                      <span className={`absolute -bottom-1.5 -right-1 text-[10px] leading-none font-mono ${isDarkPoster ? 'text-[#525660]' : 'text-[#B4B1A6]'}`}>+</span>
                    </div>

                    {/* Header: RPG Rank Stamp + Overall Score + Archetype + National Percentile */}
                    {posterFormat === 'strava' ? (
                      <div
                        className={`relative z-10 pb-2.5 border-b flex items-center justify-between gap-4 ${
                          isDarkPoster ? 'border-[#252830]' : 'border-[#E6E4DC]'
                        }`}
                      >
                        <div className="flex items-center gap-3.5 min-w-0">
                          <div className="flex items-center gap-2 shrink-0">
                            <span
                              className={`px-2 py-0.5 text-[10.5px] font-bold tracking-wider uppercase rounded-xs num-tabular ${
                                isDarkPoster ? 'bg-[#E85A2A] text-white' : 'bg-[#111214] text-white'
                              }`}
                            >
                              RANK {overallGrade}
                            </span>
                            <span className="text-[28px] font-bold leading-none num-tabular tracking-tight">
                              {Math.round(report.overallScore)}
                            </span>
                          </div>
                          <span
                            aria-hidden="true"
                            className={`h-7 w-px shrink-0 ${isDarkPoster ? 'bg-[#252830]' : 'bg-[#E6E4DC]'}`}
                          />
                          <div className="min-w-0">
                            <div
                              className={`text-[11px] font-medium leading-tight truncate ${
                                isDarkPoster ? 'text-[#A0A5B1]' : 'text-[#5E626B]'
                              }`}
                            >
                              {profile.nickname}
                            </div>
                            <div className="flex items-baseline gap-2 min-w-0 mt-0.5">
                              <span className="font-editorial text-[15px] font-bold tracking-tight leading-tight truncate">
                                {displayRiderType}
                              </span>
                              {!isEn && (
                                <span
                                  className={`text-[9.5px] tracking-wider uppercase shrink-0 ${
                                    isDarkPoster ? 'text-[#6B7280]' : 'text-[#9A978D]'
                                  }`}
                                >
                                  {report.riderTypeEn}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className={`text-xs num-tabular shrink-0 ${isDarkPoster ? 'text-[#9CA3AF]' : 'text-[#5E626B]'}`}>
                          {posterComparePrefix}{' '}
                          <strong className={isDarkPoster ? 'text-white font-semibold' : 'text-[#111214] font-semibold'}>
                            {isLocked ? coarsePctBand : `${report.overallPercentile}%`}
                          </strong>
                        </div>
                      </div>
                    ) : (
                      <div
                        className={`relative z-10 ${
                          posterFormat === 'wechat' ? 'pb-2.5' : 'pb-3'
                        } border-b ${isDarkPoster ? 'border-[#252830]' : 'border-[#E6E4DC]'}`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2.5">
                            <span
                              className={`px-2 py-0.5 text-[11px] font-bold tracking-wider uppercase rounded-xs num-tabular ${
                                isDarkPoster ? 'bg-[#E85A2A] text-white' : 'bg-[#111214] text-white'
                              }`}
                            >
                              RANK {overallGrade}
                            </span>
                            <span
                              className={`${
                                posterFormat === 'wechat' ? 'text-[28px]' : 'text-3xl'
                              } font-bold leading-none num-tabular tracking-tight`}
                            >
                              {Math.round(report.overallScore)}
                            </span>
                          </div>
                          <div className={`text-xs num-tabular truncate max-w-[52%] text-right ${isDarkPoster ? 'text-[#9CA3AF]' : 'text-[#5E626B]'}`}>
                            {posterComparePrefix}{' '}
                            <strong className={isDarkPoster ? 'text-white font-semibold' : 'text-[#111214] font-semibold'}>
                              {isLocked ? coarsePctBand : `${report.overallPercentile}%`}
                            </strong>
                          </div>
                        </div>

                        <div className="mt-2 space-y-0.5">
                          <div
                            className={`text-[12px] font-medium leading-tight truncate ${
                              isDarkPoster ? 'text-[#A0A5B1]' : 'text-[#5E626B]'
                            }`}
                          >
                            {profile.nickname}
                          </div>
                          <div className="flex items-baseline justify-between gap-2">
                            <div className="font-editorial text-[16px] font-bold tracking-tight leading-snug truncate">
                              {displayRiderType}
                            </div>
                            {!isEn && (
                              <span
                                className={`text-[10px] tracking-wider uppercase shrink-0 ${
                                  isDarkPoster ? 'text-[#6B7280]' : 'text-[#9A978D]'
                                }`}
                              >
                                {report.riderTypeEn}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Body: Deterministic ratio-tailored composition (3:4 portrait stack, 1:1 square split, 16:9 widescreen split) */}
                    {posterFormat === 'wechat' ? (
                      <div className="relative z-10 flex-1 grid grid-cols-12 items-center gap-3.5 py-2">
                        <div className="col-span-6 flex flex-col items-center justify-center gap-2">
                          <div className="w-[212px] mx-auto">
                            <EditorialRadarSvg
                              report={report}
                              lockedForFree={isLocked}
                              darkPoster={isDarkPoster}
                              compactLabels
                              isEn={isEn}
                            />
                          </div>
                          {renderPosterAchievements('center')}
                        </div>
                        <div className="col-span-6">
                          {renderPosterAttributeBars('stack6')}
                        </div>
                      </div>
                    ) : posterFormat === 'strava' ? (
                      <div className="relative z-10 flex-1 grid grid-cols-12 items-center gap-5 py-1.5">
                        <div className="col-span-5">
                          <div className="w-[214px] mx-auto">
                            <EditorialRadarSvg
                              report={report}
                              lockedForFree={isLocked}
                              darkPoster={isDarkPoster}
                              compactLabels
                              isEn={isEn}
                            />
                          </div>
                        </div>
                        <div className="col-span-7 space-y-3">
                          {renderPosterAttributeBars('grid2x3')}
                          {renderPosterAchievements('start')}
                          <p
                            className={`font-editorial text-[12.5px] leading-snug tracking-wide truncate pt-0.5 ${
                              isDarkPoster ? 'text-[#D1D5DB]' : 'text-[#2B2D33]'
                            }`}
                          >
                            {activeQuote}
                          </p>
                        </div>
                      </div>
                    ) : (
                      <div className="relative z-10 flex-1 flex flex-col justify-center gap-2.5 py-1.5">
                        <div className="w-[214px] mx-auto">
                          <EditorialRadarSvg
                            report={report}
                            lockedForFree={isLocked}
                            darkPoster={isDarkPoster}
                            compactLabels
                            isEn={isEn}
                          />
                        </div>
                        {renderPosterAttributeBars('grid2x3')}
                        <div className="pt-0.5">{renderPosterAchievements('center')}</div>
                      </div>
                    )}

                    {/* Emotional Quote + Footer (QR Watermark for Free / Optional Pro, Pure Clean Minimal for Pro) */}
                    {showQrWatermark ? (
                      posterFormat === 'strava' ? (
                        <div
                          className={`relative z-10 flex items-center justify-between gap-3 pt-2 border-t ${
                            isDarkPoster ? 'border-[#252830]' : 'border-[#E6E4DC]'
                          }`}
                        >
                          <div className="min-w-0 flex items-center gap-2 text-[10.5px] truncate">
                            <span
                              className={`font-bold tracking-wider uppercase num-tabular shrink-0 ${
                                isDarkPoster ? 'text-[#ECEEF2]' : 'text-[#111214]'
                              }`}
                            >
                              {pick('CYCLINGHUB · 六边形战力实验室', 'CYCLINGHUB · POWER PROFILE LAB')}
                            </span>
                            <span className={isDarkPoster ? 'text-[#4B505C]' : 'text-[#C5C2B8]'}>·</span>
                            <span className={`truncate ${isDarkPoster ? 'text-[#8C929E]' : 'text-[#5E626B]'}`}>
                              {pick('扫码免费测你的骑行战力与车手画像', 'Scan to test your power profile free')}
                            </span>
                            <span className={isDarkPoster ? 'text-[#4B505C]' : 'text-[#C5C2B8]'}>·</span>
                            <span
                              className={`font-semibold num-tabular tracking-wide shrink-0 ${
                                isDarkPoster ? 'text-[#E85A2A]' : 'text-[#D94E1F]'
                              }`}
                            >
                              hub.cycline.top
                            </span>
                          </div>
                          <div
                            className={`w-[38px] h-[38px] p-0.5 rounded-sm bg-white border shrink-0 shadow-2xs ${
                              isDarkPoster ? 'border-[#323640]' : 'border-[#DCD9D0]'
                            }`}
                          >
                            <HubQrCodeSvg ariaLabel={pick('hub.cycline.top 二维码', 'hub.cycline.top QR code')} />
                          </div>
                        </div>
                      ) : (
                        <div className="relative z-10 space-y-2 pt-1">
                          <p
                            className={`font-editorial text-center text-[12.5px] leading-snug tracking-wide ${
                              isDarkPoster ? 'text-[#D1D5DB]' : 'text-[#2B2D33]'
                            }`}
                          >
                            {activeQuote}
                          </p>

                          <div
                            className={`flex items-center justify-between gap-3 pt-2 border-t ${
                              isDarkPoster ? 'border-[#252830]' : 'border-[#E6E4DC]'
                            }`}
                          >
                            <div className="min-w-0 space-y-0.5">
                              <div
                                className={`text-[10.5px] font-bold tracking-wider uppercase num-tabular ${
                                  isDarkPoster ? 'text-[#ECEEF2]' : 'text-[#111214]'
                                }`}
                              >
                                {pick('CYCLINGHUB · 六边形战力实验室', 'CYCLINGHUB · POWER PROFILE LAB')}
                              </div>
                              <div
                                className={`text-[10px] leading-tight ${
                                  isDarkPoster ? 'text-[#8C929E]' : 'text-[#5E626B]'
                                }`}
                              >
                                {pick('扫码免费测你的骑行战力与车手画像', 'Scan to test your cycling power profile & rider type free')}
                              </div>
                              <div
                                className={`text-[10.5px] font-semibold num-tabular tracking-wide ${
                                  isDarkPoster ? 'text-[#E85A2A]' : 'text-[#D94E1F]'
                                }`}
                              >
                                hub.cycline.top
                              </div>
                            </div>

                            <div
                              className={`${
                                posterFormat === 'wechat' ? 'w-[46px] h-[46px]' : 'w-[50px] h-[50px]'
                              } p-1 rounded-md bg-white border shrink-0 shadow-2xs ${
                                isDarkPoster ? 'border-[#323640]' : 'border-[#DCD9D0]'
                              }`}
                            >
                              <HubQrCodeSvg ariaLabel={pick('hub.cycline.top 二维码', 'hub.cycline.top QR code')} />
                            </div>
                          </div>
                        </div>
                      )
                    ) : posterFormat === 'strava' ? (
                      <div
                        className={`relative z-10 flex items-center justify-between text-[10px] pt-2 border-t num-tabular tracking-wider ${
                          isDarkPoster
                            ? 'border-[#252830] text-[#7C818C]'
                            : 'border-[#E6E4DC] text-[#8C9099]'
                        }`}
                      >
                        <span>CYCLINGHUB · S2026</span>
                        <span>hub.cycline.top</span>
                      </div>
                    ) : (
                      <div className="relative z-10 space-y-2 pt-1">
                        <p
                          className={`font-editorial text-center text-[12.5px] leading-snug tracking-wide ${
                            isDarkPoster ? 'text-[#D1D5DB]' : 'text-[#2B2D33]'
                          }`}
                        >
                          {activeQuote}
                        </p>

                        <div
                          className={`flex items-center justify-between text-[10px] pt-2 border-t num-tabular tracking-wider ${
                            isDarkPoster
                              ? 'border-[#252830] text-[#7C818C]'
                              : 'border-[#E6E4DC] text-[#8C9099]'
                          }`}
                        >
                          <span>CYCLINGHUB · S2026</span>
                          <span>hub.cycline.top</span>
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Real PNG <img> overlay outside posterRef: enables native mobile/WeChat long-press save & desktop right-click copy */}
                {posterDataUrl && (
                  <img
                    src={posterDataUrl}
                    alt={isEn ? `${profile.nickname} Power Profile Card` : `${profile.nickname} 骑行成就卡`}
                    draggable={false}
                    onContextMenu={handlePosterLongPressSave}
                    style={{ WebkitTouchCallout: 'default', WebkitUserSelect: 'none' }}
                    className="absolute inset-0 w-full h-full object-fill rounded-xl z-20"
                  />
                )}
              </div>
            </div>
          </div>

          <div className="px-5 sm:px-6 py-3.5 border-t border-[#F2F2EE] bg-white shrink-0 flex items-center justify-center">
            <div className="w-full max-w-[405px] flex items-center gap-2.5">
              <button
                type="button"
                disabled={exporting}
                onClick={handleExportPoster}
                className="flex-1 h-10 px-4 rounded-xl bg-[#D94E1F] hover:bg-[#BF4117] text-white text-xs font-semibold disabled:opacity-50 transition-colors touch-manipulation"
              >
                {exporting ? pick('正在导出高清 PNG…', 'Exporting High-Res PNG…') : pick('保存高清战力卡 PNG', 'Save High-Res PNG')}
              </button>
              {!isTouchDevice && (
                <button
                  type="button"
                  disabled={copyState === 'copying'}
                  onClick={handleCopyPoster}
                  className="btn-surface h-10 px-4 rounded-xl text-xs font-semibold disabled:opacity-50 shrink-0 touch-manipulation"
                >
                  {copyState === 'copying'
                    ? pick('复制中…', 'Copying…')
                    : copyState === 'copied'
                      ? pick('已复制 ✓', 'Copied ✓')
                      : copyState === 'fallback'
                        ? pick('已下载', 'Downloaded')
                        : pick('复制图片', 'Copy Image')}
                </button>
              )}
            </div>
          </div>
        </div>
      </dialog>
    </div>
  );
}
