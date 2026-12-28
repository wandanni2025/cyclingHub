#!/usr/bin/env python3
"""
Curate, deduplicate, recompute Coggan 30s Normalized Power, clean HTML/brand artifacts,
and assign clear Chinese-first structured names across CyclingHub's workout library.
"""
import hashlib
import html
import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path('/Users/danni/Developer/cycling-workout-hub')
DATA_PATH = ROOT / 'src' / 'data' / 'workouts.json'

with DATA_PATH.open('r', encoding='utf-8') as f:
    RAW = json.load(f)


def compute_coggan_np(blocks):
    """True 30-second rolling average 4th-power Normalized Power (%FTP).
    Excludes FreeRide 0W placeholder blocks so FTP tests aren't artificially pulled down."""
    sec_powers = []
    for b in blocks or []:
        dur = int(round(b.get('duration', 0) or 0))
        if dur <= 0 or b.get('type') == 'FreeRide':
            continue
        p_lo = float(b.get('powerLow', b.get('power', 0)) or 0)
        p_hi = float(b.get('powerHigh', b.get('power', p_lo)) or p_lo)
        if dur == 1 or abs(p_hi - p_lo) < 1e-4:
            sec_powers.extend([p_lo] * dur)
        else:
            step = (p_hi - p_lo) / max(1, dur - 1)
            for i in range(dur):
                sec_powers.append(p_lo + step * i)
    n = len(sec_powers)
    if n == 0:
        return 0.0
    if n < 30:
        return round((sum(p ** 4 for p in sec_powers) / n) ** 0.25, 3)
    win_sum = sum(sec_powers[:30])
    p4_sum = (win_sum / 30.0) ** 4
    count = 1
    for i in range(30, n):
        win_sum += sec_powers[i] - sec_powers[i - 30]
        p4_sum += (win_sum / 30.0) ** 4
        count += 1
    return round((p4_sum / count) ** 0.25, 3)


def block_sig(w):
    norm = []
    for b in w.get('blocks', []):
        norm.append((
            b.get('type'),
            int(round(b.get('duration', 0) or 0)),
            round(float(b.get('powerLow', b.get('power', 0)) or 0), 2),
            round(float(b.get('powerHigh', b.get('power', 0)) or 0), 2),
        ))
    return hashlib.md5(json.dumps(norm).encode()).hexdigest()


def is_broken_workout(w):
    name = w.get('name', '')
    src = w.get('source', '')
    blocks = w.get('blocks') or []
    dur = int(w.get('duration_seconds', 0) or 0)
    if not blocks or dur < 900 or dur > 22000:
        return True, 'invalid_duration_or_empty'
    if all(b.get('type') == 'FreeRide' for b in blocks):
        return True, 'freeride_only'
    if 'wattgod' in src and re.search(r'strength|mobility|core|race_day|\brest\b', name, re.I):
        return True, 'wattgod_non_cycling'
    for b in blocks:
        p = max(
            float(b.get('power') or 0),
            float(b.get('powerLow') or 0),
            float(b.get('powerHigh') or 0),
        )
        d = int(b.get('duration') or 0)
        if p > 3.2:
            return True, f'impossible_peak_{p:.2f}'
        if p >= 1.50 and d >= 180:
            return True, f'impossible_sustained_{d}s@{p:.2f}'
        if p >= 1.25 and d >= 900:
            return True, f'impossible_vo2_{d}s@{p:.2f}'
    return False, ''


def clean_description(desc):
    if not desc:
        return ''
    s = html.unescape(desc)
    s = s.replace('\xa0', ' ')
    s = re.sub(r'\bTrainerRoad\b', 'CyclingHub', s, flags=re.I)
    s = re.sub(r'\bSufferfest\b', '经典功率课', s, flags=re.I)
    s = re.sub(r'\bZwift\b', '骑行台', s, flags=re.I)
    s = re.sub(r'\bergdb\b', '', s, flags=re.I)
    s = re.sub(r'^Week\s+\d+\s*\([^)]*\)\s*-\s*(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s*', '', s, flags=re.I)
    s = re.sub(r'(FTP|min|minutes|seconds|intervals|effort|ride|rides|work|recovery)\.(?=[A-Z])', r'\1. ', s)
    s = re.sub(r'\s+', ' ', s).strip()
    return s


def fmt_dur_short(sec):
    m = int(round(sec / 60))
    if m >= 120 and m % 30 == 0:
        h = m / 60
        return f"{int(h)}h" if h == int(h) else f"{h:.1f}h"
    return f"{m}m"


def extract_desc_interval_pattern(desc, label):
    """Extract canonical primary NxM-minute or NxM-second interval pattern from description,
    skipping recovery/rest/sprint-drill mentions and validating physiological duration."""
    if not desc:
        return None
    # Inspect only first 240 chars (the workout summary sentence, not optional drills)
    head = desc[:240]
    for m in re.finditer(
        r'\b(\d{1,2})\s*[x×]\s*(\d+(?:\.\d+)?)\s*-?\s*(minute|min|second|sec)s?(?:\s+([a-zA-Z-]+))?',
        head,
        re.I,
    ):
        reps = int(m.group(1))
        val = float(m.group(2))
        unit = m.group(3).lower()
        next_word = (m.group(4) or '').lower()
        if next_word in ('recovery', 'recoveries', 'rest', 'easy', 'valley', 'valleys', 'spin', 'form', 'cadence', 'sprint', 'sprints'):
            if label != '冲刺爆发':
                continue
        if reps < 2 or reps > 30:
            continue
        if unit.startswith('min'):
            # Sweetspot / Threshold / Tempo main intervals are at least 4 min each
            if label in ('甜区', '阈值', '阈值过欠', '节奏') and val < 4:
                continue
            if val < 0.5 or val > 60:
                continue
            if abs(val - round(val)) < 0.08:
                return f"{reps}×{int(round(val))}m"
            secs = int(round((val - int(val)) * 60))
            if secs == 30:
                return f"{reps}×{int(val)}.5m"
            return f"{reps}×{int(round(val))}m"
        else:
            if label in ('甜区', '阈值', '阈值过欠', '节奏'):
                continue
            if val < 10 or val > 180:
                continue
            return f"{reps}×{int(round(val))}s"
    return None


def detect_microburst_pattern(blocks):
    pairs = []
    for i in range(len(blocks) - 1):
        b1, b2 = blocks[i], blocks[i + 1]
        if b1.get('type') in ('Warmup', 'Cooldown', 'FreeRide'):
            continue
        p1 = ((b1.get('powerLow', b1.get('power', 0)) or 0) + (b1.get('powerHigh', b1.get('power', 0)) or 0)) / 2
        p2 = ((b2.get('powerLow', b2.get('power', 0)) or 0) + (b2.get('powerHigh', b2.get('power', 0)) or 0)) / 2
        d1 = int(round(b1.get('duration', 0) or 0))
        d2 = int(round(b2.get('duration', 0) or 0))
        if 10 <= d1 <= 60 and p1 >= 1.05 and 10 <= d2 <= 60 and p2 <= 0.90 and (p1 - p2) >= 0.25:
            pairs.append((d1, d2))
    if len(pairs) >= 8:
        modal = Counter(pairs).most_common(1)[0]
        if modal[1] >= 6:
            return f"{modal[0][0]}/{modal[0][1]}s"
    return None


def analyze_workout(w, np_pct):
    blocks = w.get('blocks') or []
    dur = int(w.get('duration_seconds', 0) or 0)
    old_name = w.get('name', '').strip()
    name_l = old_name.lower()
    desc_clean = clean_description(w.get('description', ''))
    desc_l = desc_clean.lower()
    tags_orig = set(w.get('tags') or [])

    z_sec = Counter()
    work_segs = []
    max_p = 0.0
    for idx, b in enumerate(blocks):
        d = int(round(b.get('duration', 0) or 0))
        if d <= 0:
            continue
        if b.get('type') == 'FreeRide':
            z_sec['free'] += d
            continue
        p_lo = float(b.get('powerLow', b.get('power', 0)) or 0)
        p_hi = float(b.get('powerHigh', b.get('power', p_lo)) or p_lo)
        p_avg = (p_lo + p_hi) / 2
        max_p = max(max_p, p_lo, p_hi)
        if p_avg < 0.56:
            z = 'Z1'
        elif p_avg < 0.76:
            z = 'Z2'
        elif p_avg < 0.85:
            z = 'Z3'
        elif p_avg < 0.94:
            z = 'SS'
        elif p_avg < 1.05:
            z = 'Z4'
        elif p_avg < 1.21:
            z = 'Z5'
        elif p_avg < 1.50:
            z = 'Z6'
        else:
            z = 'Z7'
        z_sec[z] += d
        if b.get('type') not in ('Warmup', 'Cooldown') and p_avg >= 0.78:
            work_segs.append((idx, d, p_avg))

    clusters = []
    cur = []
    elapsed = 0
    for b in blocks:
        d = int(round(b.get('duration', 0) or 0))
        if d <= 0:
            continue
        p_lo = float(b.get('powerLow', b.get('power', 0)) or 0)
        p_hi = float(b.get('powerHigh', b.get('power', p_lo)) or p_lo)
        p_avg = (p_lo + p_hi) / 2
        is_work = (b.get('type') not in ('Warmup', 'Cooldown', 'FreeRide')) and p_avg >= 0.78
        if is_work:
            cur.append((elapsed, d, p_avg))
        else:
            if cur:
                clusters.append(cur)
                cur = []
        elapsed += d
    if cur:
        clusters.append(cur)

    main_clusters = clusters
    if len(clusters) >= 3:
        first_dur = sum(d for _, d, _ in clusters[0])
        rest_durs = [sum(d for _, d, _ in cl) for cl in clusters[1:]]
        if clusters[0][0][0] < dur * 0.22 and abs(first_dur - sum(rest_durs) / len(rest_durs)) > max(90, first_dur * 0.35):
            main_clusters = clusters[1:]

    is_over_under = 'over-under' in desc_l or 'over/under' in desc_l or 'over_under' in name_l or ' ou ' in f' {name_l} '
    if not is_over_under:
        for cl in main_clusters:
            if len(cl) >= 3:
                highs = [p for _, _, p in cl if p >= 0.99]
                lows = [p for _, _, p in cl if 0.80 <= p <= 0.96]
                if highs and lows:
                    is_over_under = True
                    break

    micro_pat = detect_microburst_pattern(blocks)
    short_sprints = [d for _, d, p in work_segs if p >= 1.45 and d <= 45]
    low_zone_frac = (z_sec['Z1'] + z_sec['Z2']) / max(1, dur)

    if 'ftp test' in name_l or 'ftp_test' in name_l or 'ramp test' in name_l or 'test' in tags_orig or 'hour of power' in name_l:
        cat = 'test'
        label = 'FTP测试'
    elif 'openers' in name_l or 'opener' in desc_l or 'shakeout' in name_l:
        cat = 'recovery'
        label = '赛前激活'
    elif 'warmup' in name_l and dur <= 2400:
        cat = 'recovery'
        label = '赛前热身'
    elif (
        ('sprint' in name_l or 'standing_starts' in name_l or 'violator' in name_l)
        or (
            dur <= 5400
            and low_zone_frac < 0.85
            and (z_sec['Z7'] >= 60 or (max_p >= 1.75 and len(short_sprints) >= 5))
            and (z_sec['Z4'] + z_sec['SS']) < 1200
            and z_sec['Z5'] < 480
        )
    ):
        cat = 'sprint'
        label = '冲刺爆发'
    elif micro_pat and (z_sec['Z5'] + z_sec['Z6'] + z_sec['Z7'] >= 180):
        cat = 'vo2max' if z_sec['Z5'] >= z_sec['Z6'] else 'anaerobic'
        label = '微间歇'
    elif z_sec['Z6'] >= 240 and z_sec['Z6'] >= z_sec['Z5'] * 0.70 and low_zone_frac < 0.85:
        cat = 'anaerobic'
        label = '无氧间歇'
    elif z_sec['Z5'] >= 360 and z_sec['Z5'] >= z_sec['Z4'] * 0.45 and low_zone_frac < 0.88:
        cat = 'vo2max'
        label = 'VO2max'
    elif is_over_under and (z_sec['Z4'] + z_sec['SS'] >= 600):
        cat = 'threshold'
        label = '阈值过欠'
    elif z_sec['Z4'] >= 600 and z_sec['Z4'] >= z_sec['SS'] * 0.55:
        cat = 'threshold'
        label = '阈值'
    elif z_sec['SS'] >= 720:
        cat = 'sweetspot'
        label = '甜区'
    elif z_sec['Z3'] >= 900:
        cat = 'tempo'
        label = '节奏'
    elif dur >= 9000:
        cat = 'endurance'
        label = '长骑耐力'
    elif dur <= 4500 and (np_pct < 0.58 or (z_sec['Z1'] >= dur * 0.65 and np_pct < 0.62)):
        cat = 'recovery'
        label = '轻松恢复'
    else:
        cat = 'endurance'
        label = '有氧耐力'

    dur_str = fmt_dur_short(dur)
    struct = dur_str

    if label == '微间歇' and micro_pat:
        struct = f"{micro_pat} {dur_str}"
    elif label in ('轻松恢复', '有氧耐力', '长骑耐力', '赛前热身', 'FTP测试'):
        struct = dur_str
    else:
        desc_pat = extract_desc_interval_pattern(desc_clean, label)
        if desc_pat:
            struct = desc_pat
        elif main_clusters:
            min_cl = 240 if label in ('甜区', '阈值', '阈值过欠', '节奏') else 45
            cl_durs = [sum(d for _, d, _ in cl) for cl in main_clusters if sum(d for _, d, _ in cl) >= min_cl]
            c_min = [int(round(d / 60)) for d in cl_durs if d >= 90]
            c_sec = [int(round(d)) for d in cl_durs if d < 90]
            if len(cl_durs) >= 2 and len(c_min) == len(cl_durs) and max(c_min) - min(c_min) <= max(2, int(min(c_min) * 0.25)):
                struct = f"{len(c_min)}×{int(round(sum(c_min) / len(c_min)))}m"
            elif len(cl_durs) >= 2 and len(c_sec) == len(cl_durs) and max(c_sec) - min(c_sec) <= 15:
                struct = f"{len(c_sec)}×{int(round(sum(c_sec) / len(c_sec)))}s"
            elif len(cl_durs) == 1 and cl_durs[0] >= 600:
                struct = f"1×{int(round(cl_durs[0] / 60))}m"
            else:
                struct = dur_str

    clean_tags = set()
    clean_tags.add(cat)
    if is_over_under:
        clean_tags.add('over-under')
    if len(main_clusters) >= 3 or micro_pat or label in ('VO2max', '无氧间歇', '阈值过欠', '微间歇'):
        clean_tags.add('interval')
    if z_sec['SS'] >= 900 and cat != 'sweetspot':
        clean_tags.add('sweetspot')
    if z_sec['Z4'] >= 600 and cat != 'threshold':
        clean_tags.add('threshold')
    if z_sec['Z5'] >= 360 and cat != 'vo2max':
        clean_tags.add('vo2max')
    if z_sec['Z3'] >= 1200 and cat not in ('tempo', 'sweetspot'):
        clean_tags.add('tempo')
    if z_sec['Z2'] >= 2400 and cat not in ('endurance', 'recovery'):
        clean_tags.add('endurance')
    if z_sec['Z6'] >= 240 and cat != 'anaerobic':
        clean_tags.add('anaerobic')
    if len(short_sprints) >= 3 and cat == 'sprint':
        clean_tags.add('sprint')
    orig_cat = (w.get('category') or '').lower()
    if orig_cat in ('base', 'build', 'specialty', 'polarized'):
        clean_tags.add(orig_cat)

    return cat, label, struct, desc_clean, sorted(clean_tags)


SPECIAL_NAME_MAP = {
    '15x1x2': 'VO2max 15×1m · 节奏恢复间歇',
    '3x10x5 Negative Split SST': '甜区负分段 3×10m · 渐进发力',
    '3x10x5 SST': '经典甜区 3×10m · 稳态巡航',
    'Active Recovery': '主动恢复 60m · 低压排酸',
    'Active Recovery - Z1/Z2': '主动恢复 45m · Z1/Z2 排酸',
    'Descending Pyramid': '递减金字塔间歇 70m · 阶梯降时',
    'Drive for the Line': '终点突围 60m · 变速冲刺',
    'Fat Boy Intervals': '递减金字塔 50m · 5m→30s 高强间歇',
    'Hour Of Power': '一小时阈值巡航 70m · 模拟 TT',
    'Traditional SST': '经典甜区 65m · 持续巡航',
    'Tempo Bursts': '节奏突击 53m · 变速拉扯',
    'FasCat': '甜区变速 42m · 阶梯间歇',
    'Plus30': '阈值加压 61m · 阶梯拉升',
    'Warmup (short)': '赛前热身 30m · 渐进唤醒',
    'Fondo W1D2 Intervals': '格兰芬多间歇 55m · 节奏切换',
    'Fondo W1D3': '格兰芬多耐力 65m · 稳态有氧',
    'Maffetone HR - 20m': 'MAF 低心率有氧 35m · 20m 主课',
    'Maffetone HR - 30m': 'MAF 低心率有氧 45m · 30m 主课',
    'Maffetone HR - 45m': 'MAF 低心率有氧 60m · 45m 主课',
    'Maffetone Ramp HR - 30m': 'MAF 渐进有氧 45m · 坡度爬升',
    'Z2 Foundation 5x 5m / 2m': 'Z2 有氧基础 5×5m · 踏频练习',
    'Z2 Foundation 6x 6m / 2m NC': 'Z2 有氧基础 6×6m · 稳态耐力',
    "1 x 30' @ Z4, Z3 (5' @ 95%, 5' @ 85%)": '阈值过欠 1×30m · 95/85% 交替',
    "1 x 60' @ Z4 (100%)": '持续阈值 1×60m · 100% FTP',
    "2 x 20' @ Z4 (100%)": '经典阈值 2×20m · 100% FTP',
    "2 x 30' + 40' @ Z4/Z3 (5' @ 95%, 5' @ 85%)": '长时阈值过欠 2×30m+40m · 95/85%',
    "2 x 30' @ Z4, Z3 OU (5' @ 95%, 5' @ 85%)": '阈值过欠 2×30m · 95/85% 交替',
    "3 x 10' @ Z5, Z4 (2' @ 120%, 8' @ 100%)": '高开稳持 3×10m · 2m120%+8m100%',
    "5 x 6' @ Z5 (110%)": 'VO2max 长间歇 5×6m · 110% FTP',
    "6 x 5' @ Z5 (120%)": 'VO2max 6×5m · 120% FTP',
    "6 x 5' @ Z5 (110%)": 'VO2max 6×5m · 110% FTP',
    "FTP Test (20', Allen) + 20' @ Z4 (100%)": 'FTP 20分钟测试 + 20m 阈值巩固',
    "FTP Test (20', Allen)": 'FTP 20分钟测试 · Allen 标准',
    'AC_Breakaway_20min': '无氧突围间歇 24m · 短时拉扯',
    'AC_Repeats_25min': '无氧重复间歇 27m · 高强输出',
    'AC_Tabata-Style_30min': '无氧 Tabata 间歇 30m · 20/10s',
    'Endurance 25min': '短时有氧耐力 28m · Z2 稳态',
    'Endurance 35min': '短时有氧耐力 38m · Z2 稳态',
    'FTP_Endurance_20min': '阈值耐力 25m · 紧凑巡航',
    'FTP_Over-Under_35min': '阈值过欠 36m · 上下切换',
    'FTP_Sustained_25min': '持续阈值 28m · 稳态输出',
    'FTP_Threshold_30min': '紧凑阈值 33m · 间歇巩固',
    'MAP_Attack_20min': '最大有氧突击 25m · VO2 节奏',
    'MAP_Micro-Bursts_35min': 'VO2max 微间歇 36m · 高频拉扯',
    'MAP_Progressive_25min': '渐进 VO2max 25m · 阶梯爬升',
    'MAP_Pyramid_30min': 'VO2max 金字塔 31m · 升降间歇',
    'NM-AC_Mixed_30min': '冲刺无氧混合 30m · 爆发重复',
    'NM_Sprint_Drills_20min': '神经肌肉冲刺 27m · 10s 全力',
    'NM_Standing_Starts_25min': '站姿起脚冲刺 29m · 15s 爆发',
    'Recovery 20min': '轻松恢复 23m · 短时排酸',
    'Recovery 30min': '轻松恢复 33m · 低压巡航',
    'Sweet Spot 20min': '紧凑甜区 25m · 高效巡航',
    'Sweet Spot 25min': '紧凑甜区 29m · 高效巡航',
    'Sweet Spot 30min': '紧凑甜区 33m · 高效巡航',
    'Sweet Spot 35min': '紧凑甜区 39m · 高效巡航',
    'Tempo 20min': '短时节奏 23m · Z3 巡航',
    'Tempo 30min': '短时节奏 33m · Z3 巡航',
    'Threshold 20min': '紧凑阈值 27m · 高效刺激',
    'Threshold 30min': '紧凑阈值 35m · 高效刺激',
    'VO2max 20min': '紧凑 VO2max 26m · 高效间歇',
    'VO2max 25min': '紧凑 VO2max 29m · 高效间歇',
    'VO2max 30min': '紧凑 VO2max 30m · 高效间歇',
    'VO2max 35min': '紧凑 VO2max 35m · 高效间歇',
}


def build_clean_name(w, label, struct):
    orig = w.get('name', '').strip()
    src = w.get('source', '')

    if orig in SPECIAL_NAME_MAP:
        return SPECIAL_NAME_MAP[orig]

    if orig.startswith('Sufferfest - '):
        code = re.sub(r'^Sufferfest\s*-\s*', '', orig).strip()
        code = re.sub(r'\s+(20\d{2})$', '', code).strip()
        return f"{label} {struct} · {code}"

    if 'wattgod' in src:
        dur_str = fmt_dur_short(w['duration_seconds'])
        np_pct = int(round(w['normalized_power_pct'] * 100))
        if label == 'FTP测试':
            return f"FTP 20分钟测试 · 赛前评估 {dur_str}"
        if label == '赛前激活':
            return f"赛前激活 Openers {dur_str}"
        if label in ('长骑耐力', '有氧耐力', '轻松恢复', '节奏'):
            return f"{label} {dur_str} · {np_pct}% 巡航"
        return f"{label} {struct} · 专项间歇 {dur_str}"

    code = re.sub(r'\s*-\s*ergdb\s*$', '', orig, flags=re.I).strip()
    if orig == 'ZeCanon Intervals':
        return f"{label} {fmt_dur_short(w['duration_seconds'])} · ZeCanon"
    return f"{label} {struct} · {code}"


stats = Counter()
candidates = []
for w in RAW:
    broken, reason = is_broken_workout(w)
    if broken:
        stats[f'removed:{reason}'] += 1
        continue
    candidates.append(w)


def source_priority(w):
    src = w.get('source', '')
    if src == 'trainerroad-plans':
        return (0, -len(w.get('description') or ''), -len(w.get('blocks') or []))
    if src == 'trainerroad':
        return (1, -len(w.get('description') or ''), -len(w.get('blocks') or []))
    if src == 'structured-cycling-phisad':
        return (2, -len(w.get('blocks') or []), 0)
    if 'zwift' in src:
        has_year = 1 if re.search(r'\b20\d{2}\b', w.get('name', '')) else 0
        return (3, has_year, -len(w.get('blocks') or []))
    return (4, -len(w.get('blocks') or []), 0)


candidates.sort(key=source_priority)

seen_sigs = set()
seen_tr_names = set()
seen_sufferfest_base = set()
seen_wattgod_ftp = False
kept = []

for w in candidates:
    src = w.get('source', '')
    orig = w.get('name', '').strip()

    if 'wattgod' in src:
        blocks = w.get('blocks') or []
        if len(blocks) < 5 and w.get('duration_seconds', 0) < 10200:
            stats['removed:wattgod_simple_filler'] += 1
            continue
        if 'ftp_test' in orig.lower():
            if seen_wattgod_ftp:
                stats['removed:dup_wattgod_ftp'] += 1
                continue
            seen_wattgod_ftp = True

    if src in ('trainerroad', 'trainerroad-plans'):
        norm_tr = re.sub(r'\s*-\s*ergdb\s*$', '', orig, flags=re.I).strip().lower()
        if norm_tr in seen_tr_names:
            stats['removed:dup_tr_name'] += 1
            continue
        seen_tr_names.add(norm_tr)

    if orig.startswith('Sufferfest - '):
        base = re.sub(r'\s+20\d{2}$', '', orig).lower()
        if base in seen_sufferfest_base:
            stats['removed:dup_sufferfest_year'] += 1
            continue
        seen_sufferfest_base.add(base)

    sig = block_sig(w)
    if sig in seen_sigs:
        stats['removed:dup_blocks'] += 1
        continue
    seen_sigs.add(sig)

    kept.append(w)

curated = []
name_usage = Counter()
edge_check = {}

for w in kept:
    np_pct = compute_coggan_np(w.get('blocks') or [])
    if np_pct <= 0.1 or np_pct > 1.6:
        stats['removed:bad_recomputed_np'] += 1
        continue
    w_copy = dict(w)
    w_copy['normalized_power_pct'] = np_pct
    cat, label, struct, desc_clean, clean_tags = analyze_workout(w_copy, np_pct)
    new_name = build_clean_name(w_copy, label, struct)

    if name_usage[new_name] > 0:
        dur_m = int(round(w_copy['duration_seconds'] / 60))
        np_i = int(round(np_pct * 100))
        alt = f"{new_name}（{dur_m}m/{np_i}%）"
        if name_usage[alt] > 0:
            alt = f"{new_name} #{name_usage[new_name] + 1}"
        new_name = alt
    name_usage[new_name] += 1

    orig_name = w.get('name', '')
    if orig_name in ("Clingman's", "Moosilaukee", "Carson -2", "Pomponio", "Burda", "Jeseokbong", "Carpathian Peak", "Spencer +2", "Antelope", "Lamarck", "Pettit", "Baxter", "Fat Boy Intervals", "Sufferfest - Angels"):
        edge_check[orig_name] = (cat, new_name, int(round(w_copy['duration_seconds'] / 60)), int(round(np_pct * 100)))

    w_copy['name'] = new_name
    w_copy['description'] = desc_clean
    w_copy['category'] = cat
    w_copy['tags'] = clean_tags
    w_copy['source'] = 'library'
    w_copy['author'] = ''
    w_copy['raw_zwo_file'] = ''
    curated.append(w_copy)

CAT_ORDER = {
    'sweetspot': 0,
    'threshold': 1,
    'vo2max': 2,
    'endurance': 3,
    'tempo': 4,
    'anaerobic': 5,
    'sprint': 6,
    'recovery': 7,
    'test': 8,
}
curated.sort(key=lambda x: (CAT_ORDER.get(x['category'], 9), x['duration_seconds'], x['normalized_power_pct'], x['name']))

print(f"Raw: {len(RAW)} -> Curated: {len(curated)}")
print("Categories:", Counter(x['category'] for x in curated))
print("Intensity:", Counter('easy' if x['normalized_power_pct'] < 0.55 else 'medium' if x['normalized_power_pct'] < 0.85 else 'hard' for x in curated))
print("Unique names:", len(set(x['name'] for x in curated)) == len(curated))
print("Edge case checks:")
for k, v in sorted(edge_check.items()):
    print(f"  {k:24s} -> [{v[0]:9s}] {v[1]} ({v[2]}m, NP {v[3]}%)")

if '--apply' in sys.argv:
    with DATA_PATH.open('w', encoding='utf-8') as f:
        json.dump(curated, f, ensure_ascii=False)
    print(f"SAVED {len(curated)} curated workouts to {DATA_PATH}")
