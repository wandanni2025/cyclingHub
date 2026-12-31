# CyclingHub Design System

CyclingHub follows a **Quiet Swiss Editorial Light** design language inspired by Dieter Rams, Kinfolk, Rapha, Apple Health, and Linear. The core principle is simple:

> **Let cycling data and authentic brand marks carry color; keep 100% of the surrounding UI chrome silent, flat, borderless, and spacious.**

---

## 1. Color & Surface Tokens

| Role | Token / Value | Usage |
| --- | --- | --- |
| Page Canvas | `#F7F7F5` (`--bg-canvas`) | Warm gallery paper background |
| Primary Sheet | `#FFFFFF` (`--bg-surface`) | Borderless top-level cards (`rounded-[20px]`, `p-6 sm:p-8`) |
| Tonal Surface / Input | `#F5F5F2` / `#F2F2EE` | Flat secondary buttons, inputs, textareas, selects, nested sub-panels — **NO borders** |
| Hairline Divider | `#EFEFED` / `#F2F2EE` | Single `1px` section/row dividers only (`border-t` / `border-b` / `divide-y`), never 4-sided boxes |
| Primary Ink | `#18181B` | Headings, active values, primary labels |
| Secondary Ink | `#71717A` | Body copy, metadata, ghost actions |
| Muted Ink | `#A1A1AA` | Captions, units, secondary timestamps |
| Single Brand Accent | `#D94E1F` | Strictly **1 primary CTA per view**, active nav underline, tiny Today / alert dots |
| Semantic Status Dot | `#22C55E` (`6px` dot) | Connected / completed indicator — never a mint-green box or bordered pill |

---

## 1.5 Canonical Power Zone Color Standard (`Z1–Z7`)

Every power zone bar, intensity distribution chart, workout thumbnail, ride detail breakdown, and periodic review card MUST import `ZONE_COLORS` and `getZoneLabel` from `src/types.ts` — **never invent ad-hoc hex colors or generic grey/black/orange substitutes for power zones**:

| Zone | Label (ZH / EN) | %FTP | Canonical Hex (`ZONE_COLORS`) |
| --- | --- | --- | --- |
| `Z1` | 恢复 / Recovery | `< 55%` | `#9CA3AF` (灰) |
| `Z2` | 耐力 / Endurance | `55–75%` | `#3B82F6` (蓝) |
| `Z3` | 节奏 / Tempo | `75–90%` | `#22C55E` (绿) |
| `Z4` | 阈值 / Threshold | `90–105%` | `#FACC15` (黄) |
| `Z5` | VO2max / VO2max | `105–120%` | `#EF4444` (亮红) |
| `Z6` | 无氧 / Anaerobic | `120–150%` | `#991B1B` (深红) |
| `Z7` | 神经肌肉 / Neuromuscular | `≥ 150%` | `#A855F7` (紫) |

- Prefer showing individual `Z1–Z7` rows with color dot + `Z# · 标签` + duration/percentage + colored bar (matching `WorkoutBarChart.tsx` `ZoneDistribution` and `ActivityDetailModal.tsx`).
- When a compact summary must group bands (e.g., 3-band strain strip in calendar header), still anchor each band to `ZONE_COLORS.Z2` / `ZONE_COLORS.Z4` / `ZONE_COLORS.Z5` with color dots.

---

## 2. Five Non-Negotiable UI Laws

1. **No Box-Inside-a-Box (Zero Border Soup)**
   - Never put `border border-[#...]` on cards, inputs, selects, textareas, inner callouts, log lists, or badges.
   - Separate sections with generous whitespace (`gap-5 sm:gap-6`, `p-6 sm:p-8`) and tonal contrast (`#FFFFFF` on `#F7F7F5`; `#F5F5F2` inside `#FFFFFF`).
   - Use single-edge hairlines (`border-t border-[#F2F2EE]` or `divide-y divide-[#F2F2EE]`) only for list rows and calendar grid dividers.

2. **Flat Matte Controls Only (No Gradients, No Gloss, No Heavy Black Bricks)**
   - `.btn-primary`: Flat solid `#D94E1F`, white text, zero gradient, zero shadow. Maximum **1 per viewport/section**.
   - `.btn-surface`: Flat solid `#F2F2EE` (hover `#E7E7E1`), `#18181B` ink, zero border. Default for all secondary actions.
   - Ghost actions: Plain `#71717A` text (hover `#18181B`), zero container.
   - `.segmented-track`: Flat `#EFEFED` pill track with flat `#FFFFFF` active segment.
   - `.field`: Flat `#F5F5F2` input/select/textarea with zero resting border; `focus:bg-white focus:ring-1 focus:ring-[#18181B]/25`.

3. **Data Carries Color; Chrome Stays Quiet**
   - Always render `WorkoutBarChart` with authentic **Z1–Z7 power zone colors** everywhere (Workout Library, Calendar, Dashboard, Race Plan, Modal) using the exact same component.
   - Render authentic official brand icons (`public/brand/devices/*.png`, and strictly untouched `StravaBrand.tsx` / `public/brand/strava/*`) naked with generous breathing room — never boxed inside bordered chips.

4. **Zero Meaningless Hints, Low-Value Reminders, or Duplicate Flows**
   - Never add self-explanatory subtitles, UI-manual captions, AI-marketing taglines, or redundant gray hints next to headers, inputs, buttons, modals, or empty states (e.g. `用自然语言说想法，参数自动同步`, `3 秒打卡 · 自动联动…`, `自动识别…`, `点击「生成点评」…`).
   - Never add nagging informational boxes, promo strips, or redundant status callouts when the UI already shows the state. Keep only real dynamic metrics, actionable errors/feedback, genuine safety/platform-limit notices, and legal disclosures.
   - Never expose low-level engineering jargon (binary spec versions, step folding flags) in user-facing modals.
   - Clicking any workout anywhere opens the **single unified `WorkoutModal`** (`导出 .FIT`, `导出 .ZWO`, `复制速记`, `排入日历` — scheduling auto-syncs to Intervals.icu whenever connected, never split into two buttons).

5. **Selected States Without Heavy Outlines**
   - Prefer clean tonal elevation (`.card-selected` / `.chip-selected`: `#EFEFEA` or `#FFFFFF` with subtle neutral `ring-1 ring-[#D4D4CE]` / crisp bold ink + small indicator) instead of harsh thick black boxes or orange glow rings.
