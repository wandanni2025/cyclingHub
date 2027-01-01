/**
 * Lightweight zero-dependency ZIP archive extractor for .FIT bulk history uploads.
 * - Reads Central Directory records (safe for streaming/Finder/Garmin/COROS/iGPSPORT ZIPs).
 * - Supports compression method 0 (STORED) and method 8 (DEFLATE via native Web DecompressionStream).
 * - Enforces safety limits against zip bombs and ignores macOS __MACOSX / hidden resource files.
 */

export interface ExtractedZipFitFile {
  name: string;
  bytes: Uint8Array;
}

export interface FitDirectoryFileLike {
  name: string;
  size?: number;
  lastModified?: number;
  webkitRelativePath?: string;
}

export interface FilteredFitFileListResult<T extends FitDirectoryFileLike = File> {
  files: T[];
  totalScanned: number;
  skippedNonFit: number;
  skippedTempOrEmpty: number;
  truncatedCount: number;
}

const MAX_SCAN_ENTRIES = 20000;
const MAX_FIT_FILES = 1200;
export const MAX_DIRECTORY_FIT_FILES = 400;
const MAX_SINGLE_FILE_BYTES = 25 * 1024 * 1024;
const MAX_TOTAL_BYTES = 450 * 1024 * 1024;

/**
 * Recursively filters a FileList / File[] (e.g. from <input type="file" webkitdirectory multiple>)
 * down to valid .fit / .fit.gz activity files:
 * - Ignores non-.fit/.fit.gz files, dotfiles, and macOS __MACOSX / ._ metadata
 * - Ignores Zwift inProgressActivity.fit / temp files and 0-byte empty files
 * - Sorts newest-first by lastModified (tie-breaking by filename descending)
 * - Caps at maxFiles (default 400) to protect browser memory
 */
export function extractFitFilesFromFileList<T extends FitDirectoryFileLike = File>(
  files: ArrayLike<T> | Iterable<T> | null | undefined,
  maxFiles = MAX_DIRECTORY_FIT_FILES
): FilteredFitFileListResult<T> {
  const raw = files ? Array.from(files) : [];
  let skippedNonFit = 0;
  let skippedTempOrEmpty = 0;
  const candidates: Array<{ file: T; baseName: string; lastModified: number }> = [];

  for (const file of raw) {
    if (!file || typeof file.name !== 'string') continue;
    const relPath = String(file.webkitRelativePath || file.name).replace(/\\/g, '/');
    const baseName = relPath.split('/').pop() || file.name;
    const lowerBase = baseName.toLowerCase();

    if (
      !baseName ||
      relPath.includes('__MACOSX/') ||
      baseName.startsWith('._') ||
      baseName.startsWith('.')
    ) {
      skippedNonFit++;
      continue;
    }

    if (!/\.fit(?:\.gz)?$/i.test(lowerBase)) {
      skippedNonFit++;
      continue;
    }

    const isTempOrInProgress =
      /^inprogressactivity(?:\b|_|\.)/i.test(lowerBase) ||
      /^temp[._-]/i.test(lowerBase) ||
      /\.tmp\.fit(?:\.gz)?$/i.test(lowerBase);
    const isEmpty = typeof file.size === 'number' && file.size <= 0;
    if (isTempOrInProgress || isEmpty) {
      skippedTempOrEmpty++;
      continue;
    }

    candidates.push({
      file,
      baseName,
      lastModified:
        typeof file.lastModified === 'number' && Number.isFinite(file.lastModified)
          ? file.lastModified
          : 0,
    });
  }

  candidates.sort((a, b) => {
    const timeDiff = b.lastModified - a.lastModified;
    if (timeDiff !== 0) return timeDiff;
    return b.baseName.localeCompare(a.baseName);
  });

  const safeCap = Math.max(1, Math.floor(maxFiles || MAX_DIRECTORY_FIT_FILES));
  const truncatedCount = Math.max(0, candidates.length - safeCap);
  const selected = candidates.slice(0, safeCap).map((c) => c.file);

  return {
    files: selected,
    totalScanned: raw.length,
    skippedNonFit,
    skippedTempOrEmpty,
    truncatedCount,
  };
}

export function supportsDirectoryPicker(): boolean {
  if (typeof document === 'undefined' || typeof navigator === 'undefined') return false;
  if (/iPhone|iPod|Android.*Mobile/i.test(navigator.userAgent || '')) return false;
  const input = document.createElement('input');
  return 'webkitdirectory' in input;
}

interface ZipFitHeaderCandidate {
  baseName: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  dosTimestamp: number;
  numericId: number;
}

async function inflateRaw(compressed: Uint8Array, isEn = false): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'undefined') {
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    const copy = new Uint8Array(compressed.byteLength);
    copy.set(compressed);
    void writer.write(copy).then(() => writer.close());
    const resp = new Response(ds.readable);
    const buf = await resp.arrayBuffer();
    return new Uint8Array(buf);
  }
  throw new Error(
    isEn
      ? 'This browser does not support native ZIP decompression. Please unzip first and select the .FIT files directly.'
      : '当前浏览器不支持原生 ZIP 解压，请先解压后再多选 .FIT 文件上传'
  );
}

async function maybeGunzipBytes(raw: Uint8Array, isEn = false): Promise<Uint8Array> {
  if (raw.byteLength >= 2 && raw[0] === 0x1f && raw[1] === 0x8b && typeof DecompressionStream !== 'undefined') {
    try {
      const ds = new DecompressionStream('gzip');
      const writer = ds.writable.getWriter();
      const copy = new Uint8Array(raw.byteLength);
      copy.set(raw);
      void writer.write(copy).then(() => writer.close());
      const resp = new Response(ds.readable);
      const buf = await resp.arrayBuffer();
      if (buf.byteLength > MAX_SINGLE_FILE_BYTES) {
        throw new Error(isEn ? 'Decompressed file exceeds the 25MB per-file limit' : '解压后超过单文件 25MB 上限');
      }
      return new Uint8Array(buf);
    } catch {
      // Fallback: server-side FitParser also runs zlib.gunzipSync transparently
      return raw;
    }
  }
  return raw;
}

function findEndOfCentralDirectory(view: DataView, totalLen: number): number {
  const minOffset = Math.max(0, totalLen - 65557);
  for (let pos = totalLen - 22; pos >= minOffset; pos--) {
    if (view.getUint32(pos, true) === 0x06054b50) {
      return pos;
    }
  }
  return -1;
}

function decodeZipFilename(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return Array.from(bytes, (b) => String.fromCharCode(b)).join('');
  }
}

export async function extractFitFilesFromZip(
  input: ArrayBuffer | Uint8Array,
  locale: 'zh' | 'en' = 'zh'
): Promise<{ files: ExtractedZipFitFile[]; skippedNonFit: number; skippedErrors: string[] }> {
  const isEn = locale === 'en';
  const buf = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  if (buf.byteLength < 22) {
    throw new Error(isEn ? 'Invalid ZIP archive (file too small)' : '无效的 ZIP 压缩包（文件过小）');
  }

  const eocdOffset = findEndOfCentralDirectory(view, buf.byteLength);
  if (eocdOffset < 0) {
    throw new Error(
      isEn
        ? 'Could not read ZIP directory. Please verify this is a valid .zip archive.'
        : '无法识别 ZIP 目录结构，请确认上传的是标准 .zip 文件'
    );
  }

  const entryCount = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  if (cdOffset + cdSize > buf.byteLength) {
    throw new Error(isEn ? 'ZIP archive is corrupted or incomplete' : 'ZIP 文件已损坏或下载不完整');
  }

  const files: ExtractedZipFitFile[] = [];
  let skippedNonFit = 0;
  const skippedErrors: string[] = [];
  let totalExtractedBytes = 0;
  let cursor = cdOffset;
  const scanLimit = Math.min(entryCount, MAX_SCAN_ENTRIES);
  const candidates: ZipFitHeaderCandidate[] = [];

  // Pass 1: Fast Central Directory scan across up to 20,000 entries so media/*.jpg & CSVs
  // in large Strava export archives never crowd out .fit / .fit.gz rides.
  for (let i = 0; i < scanLimit && cursor + 46 <= cdOffset + cdSize; i++) {
    if (view.getUint32(cursor, true) !== 0x02014b50) break;

    const compressionMethod = view.getUint16(cursor + 10, true);
    const modTime = view.getUint16(cursor + 12, true);
    const modDate = view.getUint16(cursor + 14, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const fileNameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const nameBytes = buf.subarray(cursor + 46, cursor + 46 + fileNameLen);
    const rawPath = decodeZipFilename(nameBytes);
    cursor += 46 + fileNameLen + extraLen + commentLen;

    // Skip folders, macOS metadata, hidden files, and non-.fit / non-.fit.gz files
    const baseName = rawPath.split('/').pop() || '';
    if (
      rawPath.endsWith('/') ||
      rawPath.includes('__MACOSX/') ||
      baseName.startsWith('._') ||
      !/\.fit(?:\.gz)?$/i.test(baseName)
    ) {
      if (!rawPath.endsWith('/') && !rawPath.includes('__MACOSX/') && !baseName.startsWith('._')) {
        skippedNonFit++;
      }
      continue;
    }

    const numMatch = baseName.match(/(\d{6,})/);
    candidates.push({
      baseName,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      dosTimestamp: (modDate << 16) | modTime,
      numericId: numMatch ? Number(numMatch[1]) : 0,
    });
  }

  // Sort newest-first so recent years' rides are always extracted first if an archive has 1,000+ rides
  candidates.sort((a, b) => (b.dosTimestamp - a.dosTimestamp) || (b.numericId - a.numericId));
  const selectedCandidates = candidates.slice(0, MAX_FIT_FILES);

  // Pass 2: Inflate & gunzip selected .fit / .fit.gz entries
  for (const item of selectedCandidates) {
    const { baseName, compressionMethod, compressedSize, uncompressedSize, localHeaderOffset } = item;

    if (uncompressedSize > MAX_SINGLE_FILE_BYTES) {
      skippedErrors.push(isEn ? `${baseName} (exceeds 25MB per-file limit)` : `${baseName}（超过单文件 25MB 上限）`);
      continue;
    }
    if (totalExtractedBytes + uncompressedSize > MAX_TOTAL_BYTES) {
      skippedErrors.push(isEn ? `${baseName} (exceeds batch extraction size cap)` : `${baseName}（超出单次批量解压总量上限）`);
      continue;
    }

    if (localHeaderOffset + 30 > buf.byteLength || view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
      skippedErrors.push(isEn ? `${baseName} (corrupt ZIP local header)` : `${baseName}（ZIP 局部头损坏）`);
      continue;
    }

    const lNameLen = view.getUint16(localHeaderOffset + 26, true);
    const lExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buf.byteLength) {
      skippedErrors.push(isEn ? `${baseName} (truncated compressed stream)` : `${baseName}（压缩数据截断）`);
      continue;
    }

    const compressedSlice = buf.subarray(dataStart, dataEnd);
    try {
      let rawBytes: Uint8Array;
      if (compressionMethod === 0) {
        rawBytes = compressedSlice.slice();
      } else if (compressionMethod === 8) {
        rawBytes = await inflateRaw(compressedSlice, isEn);
      } else {
        skippedErrors.push(
          isEn
            ? `${baseName} (unsupported compression method #${compressionMethod})`
            : `${baseName}（不支持的压缩方式 #${compressionMethod}）`
        );
        continue;
      }
      rawBytes = await maybeGunzipBytes(rawBytes, isEn);
      totalExtractedBytes += rawBytes.byteLength;
      if (totalExtractedBytes > MAX_TOTAL_BYTES) {
        skippedErrors.push(isEn ? `${baseName} (exceeds batch extraction size cap)` : `${baseName}（超出单次批量解压总量上限）`);
        continue;
      }
      files.push({ name: baseName.replace(/\.fit\.gz$/i, '.fit'), bytes: rawBytes });
    } catch (err: any) {
      skippedErrors.push(
        isEn
          ? `${baseName} (extraction failed: ${err?.message || 'invalid format'})`
          : `${baseName}（解压失败：${err?.message || '格式异常'}）`
      );
    }
  }

  return { files, skippedNonFit, skippedErrors };
}
