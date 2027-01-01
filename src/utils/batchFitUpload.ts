import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';
import type { BatchFitProgress } from '../components/EcosystemPlatformsGrid';
import { extractFitFilesFromFileList, extractFitFilesFromZip } from './zipExtract';

export type BatchFitUploadMode = 'fit_zip' | 'zwift_folder';
export type BatchFitUploadSurface = 'connections' | 'dashboard' | 'radar';

export interface RunBatchFitUploadOptions {
  locale: 'zh' | 'en';
  surface: BatchFitUploadSurface;
  mode?: BatchFitUploadMode;
  trackRescueInline?: boolean;
  onProgress?: (progress: BatchFitProgress) => void;
}

export interface RunBatchFitUploadResult {
  ok: boolean;
  progress: BatchFitProgress | null;
  added: number;
  updated: number;
  duplicates: number;
  skipped: number;
  errors: number;
  total: number;
  statusMessage: { type: 'ok' | 'err'; text: string };
}

export async function runBatchFitUpload(
  inputFiles: FileList | File[],
  options: RunBatchFitUploadOptions
): Promise<RunBatchFitUploadResult> {
  const { locale, surface, mode = 'fit_zip', trackRescueInline = false, onProgress } = options;
  const isEn = locale === 'en';
  const pick = (zh: string, en: string) => (isEn ? en : zh);
  const rawFiles = Array.from(inputFiles || []);

  if (rawFiles.length === 0) {
    return {
      ok: false,
      progress: null,
      added: 0,
      updated: 0,
      duplicates: 0,
      skipped: 0,
      errors: 0,
      total: 0,
      statusMessage: {
        type: 'err',
        text: pick('未选择任何文件', 'No files selected'),
      },
    };
  }

  const startedAt = Date.now();
  const queue: Array<File | { name: string; bytes: Uint8Array }> = [];
  const preErrors: Array<{ name: string; detail: string }> = [];
  let zipCount = 0;
  let zipFitCount = 0;
  let folderInfo: string | undefined;

  if (mode === 'zwift_folder') {
    const filtered = extractFitFilesFromFileList(rawFiles);
    if (filtered.files.length === 0) {
      return {
        ok: false,
        progress: null,
        added: 0,
        updated: 0,
        duplicates: 0,
        skipped: filtered.skippedTempOrEmpty,
        errors: 0,
        total: 0,
        statusMessage: {
          type: 'err',
          text: pick(
            '所选目录中未找到有效 .fit 文件，请确认选择的是 文稿/Zwift/Activities（Documents/Zwift/Activities）',
            'No valid .fit files found in that folder. Please select Documents/Zwift/Activities.'
          ),
        },
      };
    }
    for (const f of filtered.files) {
      queue.push(f);
    }
    if (filtered.truncatedCount > 0) {
      folderInfo = pick(
        `已按最新时间选取最近 ${filtered.files.length} 个 .fit（目录内另有 ${filtered.truncatedCount} 个较早记录）`,
        `Selected the ${filtered.files.length} newest .fit files (${filtered.truncatedCount} older files omitted)`
      );
    } else if (filtered.skippedTempOrEmpty > 0 || filtered.skippedNonFit > 0) {
      folderInfo = pick(
        `已从目录提取 ${filtered.files.length} 个 .fit（自动跳过临时/非 .fit 文件）`,
        `Found ${filtered.files.length} .fit rides in folder (skipped temporary & non-.fit files)`
      );
    }
    analytics.track('zwift_folder_upload_start', {
      fileCount: filtered.files.length,
      surface,
    });
    if (trackRescueInline) {
      analytics.track('icu_stub_rescue_inline_upload', {
        mode: 'zwift_folder',
        fileCount: filtered.files.length,
      });
    }
  } else {
    for (const f of rawFiles) {
      if (/\.zip$/i.test(f.name)) {
        zipCount++;
        try {
          const ab = await f.arrayBuffer();
          const extracted = await extractFitFilesFromZip(ab, locale);
          zipFitCount += extracted.files.length;
          for (const entry of extracted.files) {
            queue.push(entry);
          }
          for (const errMsg of extracted.skippedErrors) {
            preErrors.push({ name: f.name, detail: errMsg });
          }
          if (extracted.files.length === 0) {
            preErrors.push({
              name: f.name,
              detail: pick('压缩包内未找到 .fit / .fit.gz 文件', 'No .fit / .fit.gz files found inside ZIP'),
            });
          }
        } catch (err: any) {
          preErrors.push({
            name: f.name,
            detail: err?.message || pick('ZIP 解压失败', 'ZIP extraction failed'),
          });
        }
      } else if (/\.fit(?:\.gz)?$/i.test(f.name)) {
        queue.push(f);
      } else {
        preErrors.push({
          name: f.name,
          detail: pick('仅支持 .fit / .fit.gz 或 .zip 格式', 'Only .fit, .fit.gz, or .zip files are supported'),
        });
      }
    }

    if (queue.length === 0) {
      return {
        ok: false,
        progress: null,
        added: 0,
        updated: 0,
        duplicates: 0,
        skipped: 0,
        errors: preErrors.length,
        total: 0,
        statusMessage: {
          type: 'err',
          text:
            preErrors[0]?.detail ||
            pick(
              '未检测到可解析的 .fit 文件，请重新选择 .fit / .fit.gz 或 .zip 压缩包',
              'No parseable .fit files found. Please select .fit, .fit.gz, or .zip files.'
            ),
        },
      };
    }

    if (trackRescueInline) {
      analytics.track('icu_stub_rescue_inline_upload', {
        mode: 'fit_zip',
        fileCount: queue.length,
      });
    }
  }

  analytics.track('fit_upload_start', {
    fileCount: queue.length,
    zipCount,
    surface,
    mode,
  });

  const progress: BatchFitProgress = {
    running: true,
    total: queue.length,
    done: 0,
    added: 0,
    updated: 0,
    duplicates: 0,
    skipped: 0,
    noPowerCount: 0,
    errors: preErrors.length,
    zipExtractedInfo:
      folderInfo ||
      (zipCount > 0
        ? pick(
            `已从 ${zipCount} 个 .zip 压缩包提取 ${zipFitCount} 个 .fit 历史记录（本地解压，并发解析）`,
            `Extracted ${zipFitCount} .fit ride${zipFitCount === 1 ? '' : 's'} from ${zipCount} .zip archive${zipCount === 1 ? '' : 's'} (local unzip, parallel parse)`
          )
        : undefined),
    items: preErrors.map((e) => ({ name: e.name, status: 'error' as const, detail: e.detail })),
  };
  onProgress?.({ ...progress, items: [...progress.items] });

  const isBatch = queue.length > 1;
  const concurrency = isBatch ? 3 : 1;
  let nextIdx = 0;

  await Promise.all(
    Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
      while (nextIdx < queue.length) {
        const cur = queue[nextIdx++];
        try {
          const res = await apiClient.uploadFitFile(cur, { skipBenchmark: isBatch, batch: isBatch });
          if (res.skipped) {
            progress.skipped++;
            const skipLabel =
              res.skipReason === 'fit_non_cycling'
                ? pick('已跳过 · 非骑行运动', 'Skipped · Non-cycling')
                : res.skipReason === 'fit_too_short'
                  ? pick('已跳过 · <10s 碎片', 'Skipped · <10s fragment')
                  : pick('已跳过 · 配置/课表', 'Skipped · Config / workout');
            progress.items.push({ name: cur.name, status: 'skipped', detail: skipLabel });
          } else if (res.duplicate) {
            progress.duplicates++;
            progress.items.push({
              name: cur.name,
              status: 'duplicate',
              detail: pick('已存在 · SHA 去重', 'Exists · Deduplicated'),
            });
          } else if (res.activity) {
            const np = Math.round(res.activity.npWatts || 0);
            if (np <= 0) progress.noPowerCount++;
            const metricTag =
              np > 0
                ? `${np}W NP`
                : res.activity.avgHr
                  ? pick(`心率 ${res.activity.avgHr}bpm`, `HR ${res.activity.avgHr} bpm`)
                  : pick(`${res.activity.distanceKm || 0}km 里程`, `${res.activity.distanceKm || 0} km ride`);
            if ((res.added || 0) > 0) {
              progress.added++;
              progress.items.push({
                name: cur.name,
                status: 'added',
                detail: pick(`新增 · ${metricTag}`, `Added · ${metricTag}`),
              });
            } else {
              progress.updated++;
              progress.items.push({
                name: cur.name,
                status: 'updated',
                detail: pick(`更新 · ${metricTag}`, `Updated · ${metricTag}`),
              });
            }
          }
        } catch (err: any) {
          const errCat = analytics.classifyError(err);
          if (errCat === 'fit_too_short' || errCat === 'fit_non_activity' || errCat === 'fit_non_cycling') {
            progress.skipped++;
            const skipLabel =
              errCat === 'fit_non_cycling'
                ? pick('已跳过 · 非骑行运动', 'Skipped · Non-cycling')
                : errCat === 'fit_too_short'
                  ? pick('已跳过 · <10s 碎片', 'Skipped · <10s fragment')
                  : pick('已跳过 · 配置/课表', 'Skipped · Config / workout');
            progress.items.push({ name: cur.name, status: 'skipped', detail: skipLabel });
          } else {
            progress.errors++;
            const shortErr = String(err?.message || pick('解析失败', 'Parse failed'))
              .replace(/^FIT 解析失败:\s*/, '')
              .slice(0, 26);
            progress.items.push({ name: cur.name, status: 'error', detail: shortErr });
          }
        } finally {
          progress.done++;
          onProgress?.({ ...progress, items: [...progress.items] });
        }
      }
    })
  );

  if (isBatch && (progress.added > 0 || progress.updated > 0)) {
    await apiClient.refreshEmpiricalBenchmark().catch(() => {});
  }

  progress.running = false;
  onProgress?.({ ...progress, items: [...progress.items] });

  const elapsedMs = Date.now() - startedAt;
  analytics.track(
    'fit_upload_success',
    {
      total: progress.total,
      added: progress.added,
      updated: progress.updated,
      duplicates: progress.duplicates,
      skipped: progress.skipped,
      noPowerCount: progress.noPowerCount,
      errors: progress.errors,
      surface,
      mode,
    },
    elapsedMs
  );
  if (mode === 'zwift_folder') {
    analytics.track(
      'zwift_folder_upload_success',
      {
        added: progress.added,
        duplicates: progress.duplicates,
        total: progress.total,
        surface,
      },
      elapsedMs
    );
  }

  let statusMessage: { type: 'ok' | 'err'; text: string };
  if (progress.added + progress.updated > 0) {
    const noPowerHint =
      progress.noPowerCount > 0
        ? pick(
            `；含 ${progress.noPowerCount} 场无功率心率/里程记录（已计入训练量与热量消耗）`,
            `; includes ${progress.noPowerCount} HR/GPS ride${progress.noPowerCount === 1 ? '' : 's'} without power (counted toward volume & kcal)`
          )
        : '';
    statusMessage = {
      type: 'ok',
      text: isEn
        ? `Import complete: ${progress.added} added${progress.updated ? `, ${progress.updated} updated` : ''}${progress.duplicates ? `, ${progress.duplicates} duplicates skipped` : ''}${progress.skipped ? `, ${progress.skipped} non-cycling/short skipped` : ''}${progress.errors ? `, ${progress.errors} failed` : ''} (dates normalized${noPowerHint}).`
        : `导入完成：新增 ${progress.added} 场${progress.updated ? `、更新 ${progress.updated} 场` : ''}${progress.duplicates ? `、去重跳过 ${progress.duplicates} 场` : ''}${progress.skipped ? `、自动过滤碎片/非骑行 ${progress.skipped} 个` : ''}${progress.errors ? `、损坏 ${progress.errors} 个` : ''}（已校准 UTC+8 日期${noPowerHint}）`,
    };
  } else if (progress.duplicates > 0) {
    statusMessage = {
      type: 'ok',
      text: pick(
        `全部 ${progress.duplicates} 个骑行文件已在你的历史记录中（已自动按文件指纹去重，无需重复导入）。`,
        `All ${progress.duplicates} ride file${progress.duplicates === 1 ? '' : 's'} are already in your history (automatically deduplicated by SHA hash).`
      ),
    };
  } else if (progress.skipped > 0 && progress.errors === 0) {
    statusMessage = {
      type: 'ok',
      text: pick(
        `已扫描 ${progress.skipped} 个文件，均为非骑行运动或 <10 秒误触碎片，已自动过滤。`,
        `Scanned ${progress.skipped} file${progress.skipped === 1 ? '' : 's'} — all were non-cycling activities or <10s fragments and were skipped.`
      ),
    };
  } else {
    statusMessage = {
      type: 'err',
      text:
        progress.items.find((x) => x.status === 'error')?.detail ||
        pick(
          '文件解析失败，请确认上传的是有效的码表 .fit / .zip 文件。',
          'Failed to parse file(s). Please verify these are valid bike-computer .fit / .zip exports.'
        ),
    };
  }

  return {
    ok: progress.added + progress.updated > 0 || progress.duplicates > 0,
    progress,
    added: progress.added,
    updated: progress.updated,
    duplicates: progress.duplicates,
    skipped: progress.skipped,
    errors: progress.errors,
    total: progress.total,
    statusMessage,
  };
}
