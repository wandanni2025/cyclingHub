/**
 * Pure client-side audio helpers for Daily Coach voice input.
 * Encodes browser MediaRecorder audio to compact 16kHz mono 16-bit PCM WAV (~32 KB/s)
 * so StepFun step-asr works identically across Chrome, Safari/iOS, Edge, Firefox, and WeChat.
 */

export const MAX_VOICE_RECORDING_SEC = 60;
export const TARGET_ASR_SAMPLE_RATE = 16000;

export function formatRecordingSeconds(totalSec: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSec) ? totalSec : 0));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function pickSupportedAudioMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  const candidates = [
    'audio/mp4',
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/ogg',
  ];
  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    } catch {
      // ignore unsupported probe errors
    }
  }
  return '';
}

/**
 * Downsamples arbitrary Float32 mono samples to 16kHz 16-bit PCM WAV bytes.
 * Pure deterministic function — works identically in browser and Node unit tests.
 */
export function encodeMonoWav16k(
  samples: Float32Array,
  sourceSampleRate: number,
  targetSampleRate = TARGET_ASR_SAMPLE_RATE
): Uint8Array {
  const srcRate = Math.max(8000, Math.round(sourceSampleRate || targetSampleRate));
  const dstRate = Math.max(8000, Math.round(targetSampleRate));

  let pcmLength: number;
  let resampled: Float32Array;
  if (srcRate === dstRate || samples.length === 0) {
    resampled = samples;
    pcmLength = samples.length;
  } else {
    const ratio = srcRate / dstRate;
    pcmLength = Math.max(1, Math.round(samples.length / ratio));
    resampled = new Float32Array(pcmLength);
    for (let i = 0; i < pcmLength; i++) {
      const pos = i * ratio;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const s0 = samples[idx] ?? 0;
      const s1 = samples[Math.min(idx + 1, samples.length - 1)] ?? s0;
      resampled[i] = s0 + (s1 - s0) * frac;
    }
  }

  const dataByteLength = pcmLength * 2;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, dstRate, true);
  view.setUint32(28, dstRate * 2, true); // byte rate (sampleRate * channels * bytesPerSample)
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, 'data');
  view.setUint32(40, dataByteLength, true);

  let offset = 44;
  for (let i = 0; i < pcmLength; i++) {
    const clamped = Math.max(-1, Math.min(1, resampled[i] || 0));
    const int16 = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    view.setInt16(offset, int16, true);
    offset += 2;
  }

  return new Uint8Array(buffer);
}

/**
 * Decodes a recorded browser Blob and re-encodes to 16kHz mono WAV.
 * Falls back gracefully to the original Blob if Web Audio decoding fails.
 */
export async function convertAudioBlobToWav16k(blob: Blob): Promise<Blob> {
  if (typeof window === 'undefined') return blob;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return blob;

  const ctx = new AudioCtx();
  try {
    const arr = await blob.arrayBuffer();
    const audioBuf = await ctx.decodeAudioData(arr.slice(0));
    const channelCount = Math.max(1, audioBuf.numberOfChannels);
    const len = audioBuf.length;
    const mono = new Float32Array(len);
    for (let ch = 0; ch < channelCount; ch++) {
      const chData = audioBuf.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        mono[i] += chData[i] / channelCount;
      }
    }
    const wavBytes = encodeMonoWav16k(mono, audioBuf.sampleRate, TARGET_ASR_SAMPLE_RATE);
    return new Blob([wavBytes.buffer as ArrayBuffer], { type: 'audio/wav' });
  } catch {
    return blob;
  } finally {
    try {
      await ctx.close();
    } catch {
      // ignore close errors
    }
  }
}
