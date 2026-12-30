/**
 * Pure Deterministic GPX Terrain, Elevation Smoothing & Cycling Climb Physics Analyzer.
 * Shared across browser client (real-time <15ms GPX drop analysis) and Node BFF server.
 *
 * Implements:
 * - Multi-format GPX `<trkpt>` & `<rtept>` XML parsing (attribute-order agnostic, zero DOM dependency)
 * - Haversine distance integration + distance-space ±120m elevation smoothing + 2.0m hysteresis gain
 * - Automated climb segment detector (false-flat saddle bridging + Fiets HC/Cat1–4 classification)
 * - Martin et al. (1998) cycling power-balance road physics solver (altitude-adjusted air density,
 *   gravity + rolling resistance + aero drag) personalized to the rider's own FTP & body mass.
 */
import type { GpxClimbSegment, GpxRouteProfile, RaceType } from '../types';

interface RawGpxPoint {
  lat: number;
  lon: number;
  ele: number | null;
}

interface DistancePoint {
  distM: number;
  eleM: number;
}

const EARTH_RADIUS_M = 6_371_000;
const BIKE_AND_KIT_KG = 8.5;
const CRR_ROAD = 0.0045;
const CDA_ROAD = 0.34;
const DRIVETRAIN_EFF = 0.97;
const GRAVITY = 9.80665;

function decodeXmlText(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

function extractGpxRouteName(xml: string, fallbackFileName?: string, locale: 'zh' | 'en' = 'zh'): string {
  const trkName = xml.match(/<(?:trk|rte)\b[^>]*>[\s\S]*?<name>([\s\S]*?)<\/name>/i)?.[1];
  const metaName = xml.match(/<metadata\b[^>]*>[\s\S]*?<name>([\s\S]*?)<\/name>/i)?.[1];
  const anyName = xml.match(/<name>([\s\S]*?)<\/name>/i)?.[1];
  const picked = decodeXmlText(trkName || metaName || anyName || '');
  if (picked) return picked.slice(0, 48);
  if (fallbackFileName) {
    const clean = fallbackFileName.replace(/\.gpx$/i, '').replace(/[_-]+/g, ' ').trim();
    if (clean) return clean.slice(0, 48);
  }
  return locale === 'en' ? 'Custom GPX Course' : '自定义 GPX 赛道路书';
}

function extractRawPoints(xml: string, tagName: 'trkpt' | 'rtept'): RawGpxPoint[] {
  const pts: RawGpxPoint[] = [];
  const openSelfOrBodyRe = new RegExp(
    `<${tagName}\\b([^>]*?)(?:\\/>|>([\\s\\S]*?)<\\/${tagName}>)`,
    'gi'
  );
  let match: RegExpExecArray | null;
  while ((match = openSelfOrBodyRe.exec(xml)) !== null) {
    const attrs = match[1] || '';
    const inner = match[2] || '';
    const latStr = attrs.match(/\blat\s*=\s*["']([^"']+)["']/i)?.[1];
    const lonStr = attrs.match(/\blon\s*=\s*["']([^"']+)["']/i)?.[1];
    if (!latStr || !lonStr) continue;
    const lat = Number(latStr);
    const lon = Number(lonStr);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      continue;
    }
    const eleStr = inner.match(/<ele\b[^>]*>([^<]+)<\/ele>/i)?.[1];
    const eleVal = eleStr !== undefined ? Number(eleStr.trim()) : NaN;
    pts.push({
      lat,
      lon,
      ele: Number.isFinite(eleVal) && eleVal > -500 && eleVal < 9000 ? eleVal : null,
    });
  }
  return pts;
}

/**
 * Solves steady-state road speed (m/s) for a given rider power, total mass, slope grade (decimal), and altitude (m).
 */
export function solveCyclingSpeedMps(params: {
  watts: number;
  totalMassKg: number;
  grade: number; // decimal, e.g. 0.06 for 6%
  altitudeM?: number;
}): number {
  const { watts, totalMassKg, grade, altitudeM = 200 } = params;
  if (grade <= -0.045) return 14.8; // safe technical descent speed ~53 km/h
  if (grade <= -0.02) return 12.6;  // ~45 km/h fast false-flat descent

  const wheelPower = Math.max(40, watts * DRIVETRAIN_EFF);
  const rho = 1.225 * Math.exp(-Math.max(0, altitudeM) / 8500);
  const theta = Math.atan(grade);
  const resistiveForce =
    totalMassKg * GRAVITY * (Math.sin(theta) + CRR_ROAD * Math.cos(theta));

  let lo = 1.1; // ~4 km/h
  let hi = 17.5; // ~63 km/h
  for (let iter = 0; iter < 18; iter++) {
    const mid = (lo + hi) / 2;
    const aeroForce = 0.5 * rho * CDA_ROAD * mid * mid;
    const requiredPower = Math.max(0, resistiveForce + aeroForce) * mid;
    if (requiredPower > wheelPower) {
      hi = mid;
    } else {
      lo = mid;
    }
  }
  return (lo + hi) / 2;
}

function classifyClimbCategory(lengthKm: number, avgGradePct: number, gainM: number): GpxClimbSegment['category'] {
  const score = lengthKm * avgGradePct * avgGradePct;
  if (score >= 580 || gainM >= 950) return 'HC';
  if (score >= 300 || gainM >= 580) return 'Cat 1';
  if (score >= 150 || gainM >= 330) return 'Cat 2';
  if (score >= 70 || gainM >= 155) return 'Cat 3';
  return 'Cat 4';
}

function pickClimbTargetPctFtp(estMinutesAt90Pct: number, locale: 'zh' | 'en' = 'zh'): { pctFtp: number; demandLabel: string } {
  const isEn = locale === 'en';
  if (estMinutesAt90Pct <= 5) {
    return {
      pctFtp: 1.06,
      demandLabel: isEn ? 'VO2max Punch (103–112% FTP)' : 'VO2max 陡坡冲顶 (103–112% FTP)',
    };
  }
  if (estMinutesAt90Pct <= 18) {
    return {
      pctFtp: 0.96,
      demandLabel: isEn ? 'Threshold Climb (93–100% FTP)' : '乳酸阈值爬坡耐受 (93–100% FTP)',
    };
  }
  if (estMinutesAt90Pct <= 48) {
    return {
      pctFtp: 0.90,
      demandLabel: isEn ? 'Sweet Spot–Threshold Sustained (87–94% FTP)' : '甜区–长阈值持续输出 (87–94% FTP)',
    };
  }
  return {
    pctFtp: 0.85,
    demandLabel: isEn ? 'Long Alpine Tempo/Threshold (82–88% FTP)' : '超长高山有氧阈值抗衰减 (82–88% FTP)',
  };
}

export function analyzeGpxRoute(
  xmlText: string,
  options?: { ftp?: number; weightKg?: number; fileName?: string; locale?: 'zh' | 'en' }
): GpxRouteProfile {
  const locale = options?.locale === 'en' ? 'en' : 'zh';
  const isEn = locale === 'en';
  if (typeof xmlText !== 'string' || !xmlText.includes('<')) {
    throw new Error(isEn ? 'Invalid GPX XML file.' : '文件内容不是有效的 GPX XML 格式');
  }

  let rawPts = extractRawPoints(xmlText, 'trkpt');
  if (rawPts.length < 5) {
    rawPts = extractRawPoints(xmlText, 'rtept');
  }
  if (rawPts.length < 5) {
    throw new Error(
      isEn
        ? 'Too few trackpoints in this GPX file (< 5 coordinates). Please upload a complete route.'
        : '该 GPX 文件轨迹点过少（少于 5 个坐标点），请上传完整的路线 GPX'
    );
  }

  const safeFtp = Math.max(80, Math.min(600, Number(options?.ftp) || 200));
  const safeWeight = Math.max(38, Math.min(140, Number(options?.weightKg) || 65));
  const totalMassKg = safeWeight + BIKE_AND_KIT_KG;
  const routeName = extractGpxRouteName(xmlText, options?.fileName, locale);

  // 1) Build cumulative distance array & backfill missing elevations smoothly
  const hasElevation = rawPts.filter((p) => p.ele !== null).length >= Math.min(10, Math.ceil(rawPts.length * 0.4));
  let cumDistM = 0;
  let lastValidEle = rawPts.find((p) => p.ele !== null)?.ele ?? 50;
  const rawDistPts: DistancePoint[] = [{ distM: 0, eleM: rawPts[0].ele ?? lastValidEle }];
  if (rawPts[0].ele !== null) lastValidEle = rawPts[0].ele;

  for (let i = 1; i < rawPts.length; i++) {
    const segM = haversineMeters(rawPts[i - 1].lat, rawPts[i - 1].lon, rawPts[i].lat, rawPts[i].lon);
    if (!Number.isFinite(segM) || segM < 0.8) continue;
    cumDistM += segM;
    if (rawPts[i].ele !== null) lastValidEle = rawPts[i].ele!;
    rawDistPts.push({ distM: cumDistM, eleM: lastValidEle });
  }

  if (cumDistM < 800 || rawDistPts.length < 4) {
    throw new Error(
      isEn
        ? 'GPX route is shorter than 0.8 km — cannot build a route profile.'
        : 'GPX 路线总长度不足 0.8 km，无法生成路线训练评估'
    );
  }

  // 2) Resample onto a uniform spatial grid (every 100m, or finer/coarser for ultra-long routes)
  //    and smooth elevation across a ±150m spatial window to suppress GPS vertical jitter.
  const stepM = cumDistM > 220_000 ? 200 : 100;
  const gridCount = Math.max(8, Math.floor(cumDistM / stepM) + 1);
  const gridDist = new Float64Array(gridCount);
  const gridRawEle = new Float64Array(gridCount);

  let srcIdx = 0;
  for (let g = 0; g < gridCount; g++) {
    const targetD = Math.min(cumDistM, g * stepM);
    gridDist[g] = targetD;
    while (srcIdx + 1 < rawDistPts.length && rawDistPts[srcIdx + 1].distM < targetD) {
      srcIdx++;
    }
    const p0 = rawDistPts[srcIdx];
    const p1 = rawDistPts[Math.min(rawDistPts.length - 1, srcIdx + 1)];
    const span = p1.distM - p0.distM;
    const t = span > 0.1 ? Math.max(0, Math.min(1, (targetD - p0.distM) / span)) : 0;
    gridRawEle[g] = p0.eleM + t * (p1.eleM - p0.eleM);
  }

  const gridEle = new Float64Array(gridCount);
  const halfWin = stepM === 100 ? 2 : 1; // ±200m triangular smoothing window
  for (let g = 0; g < gridCount; g++) {
    let wSum = 0;
    let eSum = 0;
    for (let k = -halfWin; k <= halfWin; k++) {
      const idx = Math.max(0, Math.min(gridCount - 1, g + k));
      const w = halfWin + 1 - Math.abs(k);
      wSum += w;
      eSum += gridRawEle[idx] * w;
    }
    gridEle[g] = hasElevation ? eSum / wSum : 0;
  }

  // 3) Hysteresis elevation gain / loss (2.0m deadband matches barometric altimeters)
  let gainM = 0;
  let lossM = 0;
  let minEleM = gridEle[0];
  let maxEleM = gridEle[0];
  let anchorEle = gridEle[0];
  const HYSTERESIS_M = 2.0;

  for (let g = 1; g < gridCount; g++) {
    const e = gridEle[g];
    if (e < minEleM) minEleM = e;
    if (e > maxEleM) maxEleM = e;
    const diff = e - anchorEle;
    if (diff >= HYSTERESIS_M) {
      gainM += diff;
      anchorEle = e;
    } else if (diff <= -HYSTERESIS_M) {
      lossM += -diff;
      anchorEle = e;
    }
  }

  // 4) Segment-by-segment grade, climb detection & whole-route physics time integration
  let maxGradePct = 0;
  let totalSec = 0;
  let totalWorkJ = 0;
  let weightedNpFourth = 0;

  const distanceKm = Math.round((cumDistM / 1000) * 10) / 10;
  const flatEndurancePct = distanceKm >= 100 ? 0.72 : distanceKm >= 60 ? 0.76 : 0.80;

  const segGradesPct = new Float64Array(gridCount - 1);
  for (let g = 0; g < gridCount - 1; g++) {
    const dM = Math.max(1, gridDist[g + 1] - gridDist[g]);
    const dE = gridEle[g + 1] - gridEle[g];
    const grade = hasElevation ? dE / dM : 0;
    const gradePct = grade * 100;
    segGradesPct[g] = gradePct;

    // 200m–300m smoothed max gradient so single-point glitches never report 38%
    if (g >= 1) {
      const twoSegDist = Math.max(1, gridDist[g + 1] - gridDist[g - 1]);
      const twoSegGradePct = ((gridEle[g + 1] - gridEle[g - 1]) / twoSegDist) * 100;
      if (twoSegGradePct > maxGradePct && twoSegGradePct < 28) {
        maxGradePct = twoSegGradePct;
      }
    }

    const pctFtp =
      grade >= 0.05
        ? 0.90
        : grade >= 0.025
          ? 0.84
          : grade <= -0.025
            ? 0.32
            : flatEndurancePct;
    const segWatts = safeFtp * pctFtp;
    const speedMps = solveCyclingSpeedMps({
      watts: segWatts,
      totalMassKg,
      grade,
      altitudeM: (gridEle[g] + gridEle[g + 1]) / 2,
    });
    const dt = dM / Math.max(1.2, speedMps);
    totalSec += dt;
    totalWorkJ += segWatts * dt;
    weightedNpFourth += dt * Math.pow(pctFtp, 4);
  }

  // 5) Detect continuous climbs (bridging brief <= 400m false-flat saddles with < 16m drop)
  const detectedClimbs: GpxClimbSegment[] = [];
  if (hasElevation) {
    let i = 0;
    while (i < segGradesPct.length) {
      if (segGradesPct[i] < 2.6) {
        i++;
        continue;
      }
      const startIdx = i;
      let endIdx = i + 1;
      let peakIdx = endIdx;
      let peakEle = gridEle[endIdx];
      let j = endIdx;

      while (j < segGradesPct.length) {
        if (segGradesPct[j] >= 2.2) {
          j++;
          endIdx = j;
          if (gridEle[j] >= peakEle) {
            peakEle = gridEle[j];
            peakIdx = j;
          }
        } else {
          // Look ahead up to 400m to bridge a brief saddle inside a single mountain climb
          let look = j;
          let saddleDist = 0;
          let minSaddleEle = gridEle[j];
          let resumed = false;
          while (look < segGradesPct.length && saddleDist <= 420) {
            saddleDist += gridDist[look + 1] - gridDist[look];
            minSaddleEle = Math.min(minSaddleEle, gridEle[look + 1]);
            if (peakEle - minSaddleEle > 16) break;
            if (segGradesPct[look] >= 2.8) {
              resumed = true;
              break;
            }
            look++;
          }
          if (resumed && look > j) {
            j = look;
          } else {
            break;
          }
        }
      }

      const finalEnd = Math.max(startIdx + 1, peakIdx);
      const climbDistM = gridDist[finalEnd] - gridDist[startIdx];
      const climbNetGainM = gridEle[finalEnd] - gridEle[startIdx];
      let climbPosGainM = 0;
      let climbMaxGrade = 0;
      for (let k = startIdx; k < finalEnd; k++) {
        const de = gridEle[k + 1] - gridEle[k];
        if (de > 0) climbPosGainM += de;
        if (k + 1 < finalEnd) {
          const g2 = ((gridEle[k + 2] - gridEle[k]) / Math.max(1, gridDist[k + 2] - gridDist[k])) * 100;
          if (g2 > climbMaxGrade && g2 < 28) climbMaxGrade = g2;
        } else if (segGradesPct[k] > climbMaxGrade && segGradesPct[k] < 28) {
          climbMaxGrade = segGradesPct[k];
        }
      }

      const lengthKm = climbDistM / 1000;
      const avgGradePct = climbDistM > 0 ? (climbNetGainM / climbDistM) * 100 : 0;
      const isSignificant =
        (lengthKm >= 0.55 && climbPosGainM >= 35 && avgGradePct >= 2.6) ||
        (lengthKm >= 0.35 && climbPosGainM >= 26 && avgGradePct >= 5.8);

      if (isSignificant) {
        const meanAlt = (gridEle[startIdx] + gridEle[finalEnd]) / 2;
        const speed90 = solveCyclingSpeedMps({
          watts: safeFtp * 0.90,
          totalMassKg,
          grade: avgGradePct / 100,
          altitudeM: meanAlt,
        });
        const estMin90 = (climbDistM / speed90) / 60;
        const { pctFtp, demandLabel } = pickClimbTargetPctFtp(estMin90, locale);
        const speedTarget = solveCyclingSpeedMps({
          watts: safeFtp * pctFtp,
          totalMassKg,
          grade: avgGradePct / 100,
          altitudeM: meanAlt,
        });
        const estMinutes = Math.max(1, Math.round((climbDistM / speedTarget) / 60));
        const gainRounded = Math.round(Math.max(climbNetGainM, climbPosGainM));

        detectedClimbs.push({
          index: detectedClimbs.length + 1,
          startKm: Math.round((gridDist[startIdx] / 1000) * 10) / 10,
          endKm: Math.round((gridDist[finalEnd] / 1000) * 10) / 10,
          lengthKm: Math.round(lengthKm * 10) / 10,
          gainM: gainRounded,
          avgGradePct: Math.round(avgGradePct * 10) / 10,
          maxGradePct: Math.round(Math.max(avgGradePct, climbMaxGrade) * 10) / 10,
          endEleM: Math.round(gridEle[finalEnd]),
          category: classifyClimbCategory(lengthKm, avgGradePct, gainRounded),
          estMinutes,
          targetPctFtp: pctFtp,
          demandLabel,
        });
      }

      i = Math.max(startIdx + 1, finalEnd);
    }
  }

  // Keep top 10 climbs by physiological load while preserving route km order
  const climbs =
    detectedClimbs.length <= 10
      ? detectedClimbs
      : [...detectedClimbs]
          .sort((a, b) => b.gainM * b.avgGradePct - a.gainM * a.avgGradePct)
          .slice(0, 10)
          .sort((a, b) => a.startKm - b.startKm)
          .map((c, idx) => ({ ...c, index: idx + 1 }));

  const elevationGainM = Math.round(gainM);
  const elevationLossM = Math.round(lossM);
  const estimatedFinishMin = Math.max(15, Math.round(totalSec / 60));
  const estimatedWorkKj = Math.max(120, Math.round(totalWorkJ / 1000));
  const routeIf = Math.min(1.05, Math.max(0.55, Math.pow(weightedNpFourth / Math.max(1, totalSec), 0.25)));
  const estimatedTss = Math.max(20, Math.round((totalSec * routeIf * routeIf) / 36));

  const avgClimbGradePct =
    climbs.length > 0
      ? Math.round(
          (climbs.reduce((s, c) => s + c.avgGradePct * c.lengthKm, 0) /
            Math.max(0.1, climbs.reduce((s, c) => s + c.lengthKm, 0))) *
            10
        ) / 10
      : 0;

  // Check steep gradient torque requirement at 105% FTP (< 2.85 m/s ~ 10.2 km/h => < 64 rpm on 34x30)
  const steepSpeed =
    maxGradePct >= 10
      ? solveCyclingSpeedMps({
          watts: safeFtp * 1.05,
          totalMassKg,
          grade: maxGradePct / 100,
          altitudeM: maxEleM,
        })
      : 99;
  const lowCadenceTorqueNeeded = maxGradePct >= 10.5 && steepSpeed < 2.85;

  // Route archetype & RaceType classification (explicitly detects solo ITT / Time Trial routes first)
  const elePerKm = elevationGainM / Math.max(1, distanceKm);
  const longestClimbMin = climbs.reduce((m, c) => Math.max(m, c.estMinutes), 0);
  const punchyClimbCount = climbs.filter((c) => c.estMinutes >= 2 && c.estMinutes <= 9).length;
  const isIttRoute = /(?:^|[^a-z])i?tt(?:[^a-z]|$)|计时赛|个人计时|单飞计时/i.test(routeName);

  let recommendedRaceType: RaceType = 'lake_endurance';
  let terrainArchetype = isEn ? 'Flat / Rolling Endurance' : '平路 / 缓起伏巡航耐力';
  if (isIttRoute) {
    if (longestClimbMin >= 15 || elePerKm >= 17) {
      recommendedRaceType = 'climb';
      terrainArchetype = isEn ? 'Hill-Climb ITT' : '爬坡个人计时赛 (Hill-Climb ITT)';
    } else {
      recommendedRaceType = 'lake_endurance';
      terrainArchetype = isEn ? 'Individual Time Trial (ITT) · Steady Aero Pacing' : '个人计时赛 (ITT) · 稳态阈值与气动巡航';
    }
  } else if (distanceKm < 90 && (longestClimbMin >= 20 || elePerKm >= 17)) {
    recommendedRaceType = 'climb';
    terrainArchetype = isEn ? 'Sustained Climb / Mountain Finish' : '长坡决胜 / 爬坡耐受主导';
  } else if (distanceKm >= 85 && (elevationGainM >= 950 || longestClimbMin >= 18)) {
    recommendedRaceType = 'gran_fondo';
    terrainArchetype = isEn ? 'Mountainous Gran Fondo' : '长距离多山格兰芬多';
  } else if (punchyClimbCount >= 3 || (distanceKm <= 65 && elePerKm >= 8 && longestClimbMin < 18)) {
    recommendedRaceType = 'criterium';
    terrainArchetype = isEn ? 'Rolling Hills / Punchy Repeats' : '丘陵起伏 / 多坡反复拉扯';
  } else if (distanceKm < 55 && elevationGainM < 350) {
    recommendedRaceType = 'criterium';
    terrainArchetype = isEn ? 'Fast Flat Criterium / Surge Race' : '高速平路绕圈 / 集团变速';
  }

  // Synthesize crisp coach physiological demand summary
  const demandParts: string[] = isEn
    ? [
        `${terrainArchetype} (est. finish ${Math.floor(estimatedFinishMin / 60)}h ${estimatedFinishMin % 60}m, ~${estimatedWorkKj} kJ / ${estimatedTss} TSS)`,
      ]
    : [
        `${terrainArchetype}（预计完赛约 ${Math.floor(estimatedFinishMin / 60)}h ${estimatedFinishMin % 60}m，约 ${estimatedWorkKj} kJ / ${estimatedTss} TSS）`,
      ];
  if (isIttRoute) {
    demandParts.push(
      isEn
        ? 'Solo ITT with zero drafting — success hinges on Time-to-Exhaustion (TTE) near FTP, aero-position power retention, and negative-split pacing'
        : '个人计时赛（ITT）全程单飞无集团跟风，核心决胜力在于阈值持续稳态（TTE）、气动姿势下的功率保留率以及前稳后强的负分段控瓦'
    );
  }
  if (climbs.length > 0) {
    const keyClimb = [...climbs].sort((a, b) => b.gainM - a.gainM)[0];
    demandParts.push(
      isEn
        ? `${climbs.length} categorized climbs detected; decisive climb at km ${keyClimb.startKm} (${keyClimb.lengthKm} km @ ${keyClimb.avgGradePct}%, est. ${keyClimb.estMinutes} min at ${safeFtp}W / ${safeWeight}kg — prioritize ${keyClimb.demandLabel})`
        : `共识别 ${climbs.length} 段核心爬坡，决胜坡位于 km ${keyClimb.startKm}（${keyClimb.lengthKm}km @ ${keyClimb.avgGradePct}%，按你当前 ${safeFtp}W/${safeWeight}kg 预计爬升约 ${keyClimb.estMinutes} 分钟，需重点强化${keyClimb.demandLabel.split(' ')[0]}）`
    );
  } else if (!isIttRoute) {
    demandParts.push(
      isEn
        ? 'No major climbs — focus on steady aero tempo/threshold power and low aerobic decoupling'
        : '全程无显著长坡，核心决胜力在于气动巡航稳态功率（甜区/阈值 TT）与低解耦抗衰减'
    );
  }
  if (lowCadenceTorqueNeeded) {
    demandParts.push(
      isEn
        ? `Includes steep ramps up to ${Math.round(maxGradePct * 10) / 10}% — include 60–70 rpm low-cadence torque work`
        : `存在最大 ${Math.round(maxGradePct * 10) / 10}% 陡坡，需加入 60–70rpm 低踏频力量耐力适应`
    );
  }

  // 6) Downsample to <= 130 profile tuples [km, eleM, gradePct] for lightweight SVG chart + JSON payload
  const maxProfilePts = 128;
  const stride = Math.max(1, Math.ceil(gridCount / maxProfilePts));
  const profilePoints: Array<[number, number, number]> = [];
  for (let g = 0; g < gridCount; g += stride) {
    const km = Math.round((gridDist[g] / 1000) * 100) / 100;
    const ele = Math.round(gridEle[g]);
    const gr = g < segGradesPct.length ? Math.round(segGradesPct[g] * 10) / 10 : 0;
    profilePoints.push([km, ele, gr]);
  }
  const lastKm = Math.round((cumDistM / 1000) * 100) / 100;
  if (profilePoints[profilePoints.length - 1]?.[0] !== lastKm) {
    profilePoints.push([lastKm, Math.round(gridEle[gridCount - 1]), 0]);
  }

  return {
    routeName,
    pointCount: rawPts.length,
    hasElevation,
    distanceKm,
    elevationGainM,
    elevationLossM,
    minEleM: Math.round(minEleM),
    maxEleM: Math.round(maxEleM),
    avgClimbGradePct,
    maxGradePct: Math.round(maxGradePct * 10) / 10,
    recommendedRaceType,
    terrainArchetype,
    estimatedFinishMin,
    estimatedWorkKj,
    estimatedTss,
    lowCadenceTorqueNeeded,
    demandSummary: demandParts.join(isEn ? '; ' : '；'),
    climbs,
    profilePoints,
  };
}
