/**
 * Zero-dependency ISO/IEC 18004 QR Code encoder (Byte mode, Error Correction Level M, Versions 1–8).
 * - Supports UTF-8 strings up to 152 bytes (covers all CyclingHub & Mianbaoduo checkout URLs).
 * - Evaluates all 8 standard mask patterns with the 4-rule penalty score to maximize scan speed.
 * - Produces both an SVG `<path>` and a real `<canvas>` PNG data URL (so mobile Safari/WeChat users
 *   can long-press or save the `<img>` to scan natively).
 */

interface VersionSpecM {
  version: number;
  ecPerBlock: number;
  groups: Array<{ blocks: number; dataCodewords: number }>;
  alignments: number[];
}

const VERSION_SPECS_M: VersionSpecM[] = [
  { version: 1, ecPerBlock: 10, groups: [{ blocks: 1, dataCodewords: 16 }], alignments: [] },
  { version: 2, ecPerBlock: 16, groups: [{ blocks: 1, dataCodewords: 28 }], alignments: [6, 18] },
  { version: 3, ecPerBlock: 26, groups: [{ blocks: 1, dataCodewords: 44 }], alignments: [6, 22] },
  { version: 4, ecPerBlock: 18, groups: [{ blocks: 2, dataCodewords: 32 }], alignments: [6, 26] },
  { version: 5, ecPerBlock: 24, groups: [{ blocks: 2, dataCodewords: 43 }], alignments: [6, 30] },
  { version: 6, ecPerBlock: 16, groups: [{ blocks: 4, dataCodewords: 27 }], alignments: [6, 34] },
  { version: 7, ecPerBlock: 18, groups: [{ blocks: 4, dataCodewords: 31 }], alignments: [6, 22, 38] },
  {
    version: 8,
    ecPerBlock: 22,
    groups: [
      { blocks: 2, dataCodewords: 38 },
      { blocks: 2, dataCodewords: 39 },
    ],
    alignments: [6, 24, 42],
  },
];

// GF(256) log/exp tables with primitive polynomial 0x11D
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGeneratorPoly(ecLen);
  const rem = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i++) {
    const lead = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    if (lead !== 0) {
      for (let j = 0; j < ecLen; j++) {
        rem[j] ^= gfMul(gen[j + 1], lead);
      }
    }
  }
  return rem;
}

function totalDataCodewords(spec: VersionSpecM): number {
  return spec.groups.reduce((sum, g) => sum + g.blocks * g.dataCodewords, 0);
}

function pickVersion(byteLen: number): VersionSpecM {
  for (const spec of VERSION_SPECS_M) {
    // Byte mode header: 4 bits mode (0100) + 8 bits count (V1-9) = 12 bits
    const capBytes = Math.floor((totalDataCodewords(spec) * 8 - 12) / 8);
    if (byteLen <= capBytes) return spec;
  }
  throw new Error(`QR payload too long (${byteLen} bytes > 152 max)`);
}

function buildCodewords(bytes: Uint8Array, spec: VersionSpecM): Uint8Array {
  const capacityCodewords = totalDataCodewords(spec);
  const capacityBits = capacityCodewords * 8;
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  // Mode indicator 0100 (Byte) + 8-bit character count (Versions 1–9)
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);

  // Terminator (up to 4 zero bits) + pad to byte boundary
  const term = Math.min(4, capacityBits - bits.length);
  pushBits(0, term);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataBytes = new Uint8Array(capacityCodewords);
  for (let i = 0; i < bits.length / 8; i++) {
    let b = 0;
    for (let k = 0; k < 8; k++) b = (b << 1) | bits[i * 8 + k];
    dataBytes[i] = b;
  }
  const padBytes = [0xec, 0x11];
  for (let i = bits.length / 8, p = 0; i < capacityCodewords; i++, p ^= 1) {
    dataBytes[i] = padBytes[p];
  }

  // Split into blocks, compute Reed-Solomon EC per block, then interleave
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (const g of spec.groups) {
    for (let b = 0; b < g.blocks; b++) {
      const slice = dataBytes.subarray(offset, offset + g.dataCodewords);
      offset += g.dataCodewords;
      dataBlocks.push(slice);
      ecBlocks.push(rsRemainder(slice, spec.ecPerBlock));
    }
  }

  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  const out: number[] = [];
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) out.push(blk[i]);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const blk of ecBlocks) {
      out.push(blk[i]);
    }
  }
  return new Uint8Array(out);
}

function formatInfoBits(mask: number): number {
  // EC Level M = 00
  const data = (0b00 << 3) | mask;
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function versionInfoBits(version: number): number {
  let rem = version << 12;
  for (let i = 17; i >= 12; i--) {
    if ((rem >>> i) & 1) rem ^= 0x1f25 << (i - 12);
  }
  return (version << 12) | rem;
}

function maskBit(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function drawFormatBits(modules: Uint8Array[], isFunc: boolean[][], size: number, mask: number): void {
  const bits = formatInfoBits(mask);
  const setF = (r: number, c: number, bitIdx: number) => {
    modules[r][c] = (bits >>> bitIdx) & 1;
    isFunc[r][c] = true;
  };
  // Top-left copy (MSB 14 down to LSB 0)
  const tlCols = [0, 1, 2, 3, 4, 5, 7, 8];
  for (let i = 0; i < 8; i++) setF(8, tlCols[i], 14 - i);
  const tlRows = [7, 5, 4, 3, 2, 1, 0];
  for (let i = 0; i < 7; i++) setF(tlRows[i], 8, 6 - i);

  // Split copy (bottom-left vertical & top-right horizontal)
  for (let i = 0; i < 7; i++) setF(size - 1 - i, 8, 14 - i);
  for (let i = 0; i < 8; i++) setF(8, size - 8 + i, 7 - i);
}

function penaltyScore(modules: Uint8Array[], size: number): number {
  let score = 0;
  const runPenalty = (get: (i: number) => number) => {
    let runColor = get(0);
    let runLen = 1;
    for (let i = 1; i < size; i++) {
      const v = get(i);
      if (v === runColor) {
        runLen++;
        if (runLen === 5) score += 3;
        else if (runLen > 5) score += 1;
      } else {
        runColor = v;
        runLen = 1;
      }
    }
  };

  for (let r = 0; r < size; r++) runPenalty((c) => modules[r][c]);
  for (let c = 0; c < size; c++) runPenalty((r) => modules[r][c]);

  // 2x2 same-color blocks
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = modules[r][c];
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
        score += 3;
      }
    }
  }

  // Finder-like 1:1:3:1:1 patterns surrounded by 4 light modules
  const checkFinderLike = (get: (i: number) => number) => {
    for (let i = 0; i <= size - 11; i++) {
      const p1 =
        get(i) === 1 &&
        get(i + 1) === 0 &&
        get(i + 2) === 1 &&
        get(i + 3) === 1 &&
        get(i + 4) === 1 &&
        get(i + 5) === 0 &&
        get(i + 6) === 1 &&
        get(i + 7) === 0 &&
        get(i + 8) === 0 &&
        get(i + 9) === 0 &&
        get(i + 10) === 0;
      const p2 =
        get(i) === 0 &&
        get(i + 1) === 0 &&
        get(i + 2) === 0 &&
        get(i + 3) === 0 &&
        get(i + 4) === 1 &&
        get(i + 5) === 0 &&
        get(i + 6) === 1 &&
        get(i + 7) === 1 &&
        get(i + 8) === 1 &&
        get(i + 9) === 0 &&
        get(i + 10) === 1;
      if (p1 || p2) score += 40;
    }
  };
  for (let r = 0; r < size; r++) checkFinderLike((c) => modules[r][c]);
  for (let c = 0; c < size; c++) checkFinderLike((r) => modules[r][c]);

  // Dark/light balance
  let dark = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) dark += modules[r][c];
  }
  const total = size * size;
  const k = Math.max(0, Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1);
  score += k * 10;
  return score;
}

export interface QrMatrix {
  size: number;
  modules: Uint8Array[];
}

export function encodeQrMatrix(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  const spec = pickVersion(bytes.length);
  const size = 17 + 4 * spec.version;
  const baseModules = Array.from({ length: size }, () => new Uint8Array(size));
  const isFunc = Array.from({ length: size }, () => Array<boolean>(size).fill(false));

  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    baseModules[r][c] = dark ? 1 : 0;
    isFunc[r][c] = true;
  };

  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunc(top + dr, left + dc, inOuter && (onBorder || inCore));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  const coords = spec.alignments;
  for (let i = 0; i < coords.length; i++) {
    for (let j = 0; j < coords.length; j++) {
      if (
        (i === 0 && j === 0) ||
        (i === 0 && j === coords.length - 1) ||
        (i === coords.length - 1 && j === 0)
      ) {
        continue;
      }
      const cr = coords[i];
      const cc = coords[j];
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          setFunc(cr + dr, cc + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
        }
      }
    }
  }

  // Always-dark module & reserve format info slots
  setFunc(size - 8, 8, true);
  drawFormatBits(baseModules, isFunc, size, 0);

  // Version info (V7+)
  if (spec.version >= 7) {
    const vBits = versionInfoBits(spec.version);
    for (let i = 0; i < 18; i++) {
      const bit = ((vBits >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFunc(a, b, bit);
      setFunc(b, a, bit);
    }
  }

  // Zig-zag data placement
  const codewords = buildCodewords(bytes, spec);
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((size - 1 - right) & 2) === 0;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (!isFunc[r][c]) {
          let dark = 0;
          if (bitIdx < totalBits) {
            dark = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
            bitIdx++;
          }
          baseModules[r][c] = dark;
        }
      }
    }
  }

  // Evaluate all 8 masks and select lowest penalty
  let bestMask = 0;
  let bestScore = Infinity;
  let bestGrid: Uint8Array[] = baseModules;

  for (let m = 0; m < 8; m++) {
    const candidate = baseModules.map((row) => new Uint8Array(row));
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!isFunc[r][c] && maskBit(m, r, c)) {
          candidate[r][c] ^= 1;
        }
      }
    }
    drawFormatBits(candidate, isFunc, size, m);
    const sc = penaltyScore(candidate, size);
    if (sc < bestScore) {
      bestScore = sc;
      bestMask = m;
      bestGrid = candidate;
    }
  }
  void bestMask;
  return { size, modules: bestGrid };
}

export function qrMatrixToSvgPath(qr: QrMatrix, quietZone = 2): { viewBoxSize: number; pathD: string } {
  const parts: string[] = [];
  for (let r = 0; r < qr.size; r++) {
    let c = 0;
    while (c < qr.size) {
      if (qr.modules[r][c] === 1) {
        let end = c + 1;
        while (end < qr.size && qr.modules[r][end] === 1) end++;
        const x = c + quietZone;
        const y = r + quietZone;
        const w = end - c;
        parts.push(`M${x} ${y}h${w}v1H${x}z`);
        c = end;
      } else {
        c++;
      }
    }
  }
  return {
    viewBoxSize: qr.size + quietZone * 2,
    pathD: parts.join(''),
  };
}

export function renderQrPngDataUrl(
  qr: QrMatrix,
  opts?: { scale?: number; quietZone?: number; darkColor?: string; lightColor?: string }
): string | null {
  if (typeof document === 'undefined') return null;
  const scale = opts?.scale ?? 8;
  const quiet = opts?.quietZone ?? 3;
  const totalModules = qr.size + quiet * 2;
  const px = totalModules * scale;
  const canvas = document.createElement('canvas');
  canvas.width = px;
  canvas.height = px;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = opts?.lightColor ?? '#FFFFFF';
  ctx.fillRect(0, 0, px, px);
  ctx.fillStyle = opts?.darkColor ?? '#18181B';
  for (let r = 0; r < qr.size; r++) {
    for (let c = 0; c < qr.size; c++) {
      if (qr.modules[r][c] === 1) {
        ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
      }
    }
  }
  try {
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}
