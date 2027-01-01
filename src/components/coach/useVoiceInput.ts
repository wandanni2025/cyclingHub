import { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient } from '../../services/apiClient';
import { analytics } from '../../services/analytics';
import { useI18n } from '../../i18n';

export type VoiceInputState = 'idle' | 'recording' | 'transcribing';

export interface UseVoiceInputParams {
  onTranscript: (text: string) => void;
  onError: (msg: string | null) => void;
}

export function useVoiceInput({ onTranscript, onError }: UseVoiceInputParams) {
  const { pick } = useI18n();
  const [state, setState] = useState<VoiceInputState>('idle');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [audioLevel, setAudioLevel] = useState(0);

  const stateRef = useRef<VoiceInputState>('idle');
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const cancelledRef = useRef(false);
  const startedAtRef = useRef(0);
  const tickTimerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const meterCtxRef = useRef<AudioContext | null>(null);
  const mountedRef = useRef(true);

  const supported =
    typeof window !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== 'undefined';

  const setVoiceState = useCallback((next: VoiceInputState) => {
    stateRef.current = next;
    if (mountedRef.current) setState(next);
  }, []);

  const cleanupMedia = useCallback(() => {
    if (tickTimerRef.current !== null) {
      window.clearInterval(tickTimerRef.current);
      tickTimerRef.current = null;
    }
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (meterCtxRef.current) {
      try {
        void meterCtxRef.current.close();
      } catch {
        // ignore close errors
      }
      meterCtxRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore stop errors
        }
      }
      streamRef.current = null;
    }
    recorderRef.current = null;
    if (mountedRef.current) {
      setAudioLevel(0);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelledRef.current = true;
      try {
        if (recorderRef.current && recorderRef.current.state !== 'inactive') {
          recorderRef.current.stop();
        }
      } catch {
        // ignore
      }
      cleanupMedia();
    };
  }, [cleanupMedia]);

  const stopAndTranscribe = useCallback(() => {
    if (stateRef.current !== 'recording') return;
    cancelledRef.current = false;
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.stop();
      } catch {
        cleanupMedia();
        setVoiceState('idle');
      }
    } else {
      cleanupMedia();
      setVoiceState('idle');
    }
  }, [cleanupMedia, setVoiceState]);

  const cancel = useCallback(() => {
    if (stateRef.current !== 'recording') return;
    cancelledRef.current = true;
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.stop();
      } catch {
        // ignore
      }
    }
    cleanupMedia();
    chunksRef.current = [];
    setElapsedSec(0);
    setVoiceState('idle');
    analytics.track('coach_voice_input', { ok: false, reason: 'cancelled' });
  }, [cleanupMedia, setVoiceState]);

  const start = useCallback(async () => {
    if (stateRef.current !== 'idle') return;
    onError(null);

    if (typeof window !== 'undefined' && !window.isSecureContext) {
      onError(pick('语音输入需要在 HTTPS 环境下使用', 'Voice input requires HTTPS.'));
      return;
    }
    if (!supported) {
      onError(
        pick('当前浏览器暂不支持录音，请直接输入文字', 'Voice recording is not supported in this browser.')
      );
      return;
    }

    try {
      const [stream, voiceRecorderMod] = await Promise.all([
        navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        }),
        import('../../utils/voiceRecorder'),
      ]);
      const { convertAudioBlobToWav16k, MAX_VOICE_RECORDING_SEC, pickSupportedAudioMimeType } =
        voiceRecorderMod;
      if (!mountedRef.current) {
        for (const t of stream.getTracks()) t.stop();
        return;
      }

      streamRef.current = stream;
      chunksRef.current = [];
      cancelledRef.current = false;
      startedAtRef.current = Date.now();
      setElapsedSec(0);

      // Start live mic volume meter via Web Audio AnalyserNode
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        try {
          const meterCtx = new AudioCtx();
          meterCtxRef.current = meterCtx;
          const src = meterCtx.createMediaStreamSource(stream);
          const analyser = meterCtx.createAnalyser();
          analyser.fftSize = 256;
          analyser.smoothingTimeConstant = 0.72;
          src.connect(analyser);
          const bins = new Uint8Array(analyser.frequencyBinCount);
          const pump = () => {
            if (!mountedRef.current || stateRef.current !== 'recording') return;
            analyser.getByteTimeDomainData(bins);
            let sumSq = 0;
            for (let i = 0; i < bins.length; i++) {
              const centered = (bins[i] - 128) / 128;
              sumSq += centered * centered;
            }
            const rms = Math.sqrt(sumSq / bins.length);
            const scaled = Math.min(1, Math.max(0, (rms - 0.012) * 5.2));
            setAudioLevel(scaled);
            rafRef.current = window.requestAnimationFrame(pump);
          };
          rafRef.current = window.requestAnimationFrame(pump);
        } catch {
          // level meter is optional; recording continues cleanly
        }
      }

      const mimeType = pickSupportedAudioMimeType();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      recorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          chunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        const durationMs = Date.now() - startedAtRef.current;
        const durationSec = Math.max(1, Math.round(durationMs / 1000));
        const rawType = recorder.mimeType || mimeType || 'audio/webm';
        const rawBlob = new Blob(chunksRef.current, { type: rawType });
        chunksRef.current = [];
        cleanupMedia();

        if (cancelledRef.current || !mountedRef.current) {
          setElapsedSec(0);
          setVoiceState('idle');
          return;
        }

        if (durationMs < 400 || rawBlob.size < 300) {
          setElapsedSec(0);
          setVoiceState('idle');
          onError(pick('说话时间太短，请说完再点完成', 'Recording was too short — try again.'));
          analytics.track('coach_voice_input', { ok: false, reason: 'too_short', durationSec });
          return;
        }

        setVoiceState('transcribing');
        try {
          const uploadBlob = await convertAudioBlobToWav16k(rawBlob);
          const res = await apiClient.transcribeCoachVoice(uploadBlob);
          if (!mountedRef.current) return;
          const text = String(res.text || '').trim();
          if (!text) {
            onError(
              pick('没听清，请靠近麦克风再说一遍', 'Didn’t catch any speech — please try again.')
            );
            analytics.track('coach_voice_input', { ok: false, reason: 'empty_speech', durationSec });
          } else {
            analytics.track('coach_voice_input', {
              ok: true,
              durationSec,
              charLen: text.length,
            });
            onTranscript(text);
          }
        } catch (err: unknown) {
          if (!mountedRef.current) return;
          const e = err as { code?: string; message?: string };
          onError(
            e?.message ||
              pick('语音识别暂时不可用，请直接打字', 'Voice transcription failed — please type instead.')
          );
          analytics.track('coach_voice_input', {
            ok: false,
            reason: e?.code || 'transcribe_error',
            durationSec,
          });
        } finally {
          if (mountedRef.current) {
            setElapsedSec(0);
            setVoiceState('idle');
          }
        }
      };

      recorder.start(250);
      setVoiceState('recording');

      tickTimerRef.current = window.setInterval(() => {
        const secs = Math.floor((Date.now() - startedAtRef.current) / 1000);
        if (mountedRef.current) setElapsedSec(secs);
        if (secs >= MAX_VOICE_RECORDING_SEC) {
          stopAndTranscribe();
        }
      }, 250);
    } catch (err: unknown) {
      cleanupMedia();
      setVoiceState('idle');
      const e = err as { name?: string; message?: string };
      if (e?.name === 'NotAllowedError' || e?.name === 'PermissionDeniedError') {
        onError(
          pick(
            '未获取麦克风权限，请在浏览器地址栏允许麦克风访问',
            'Microphone access denied — allow mic permission in browser settings.'
          )
        );
      } else if (e?.name === 'NotFoundError' || e?.name === 'DevicesNotFoundError') {
        onError(pick('未检测到可用麦克风设备', 'No microphone device found.'));
      } else {
        onError(
          pick('无法启动麦克风，请检查设备权限', 'Could not start microphone — check device permissions.')
        );
      }
      analytics.track('coach_voice_input', { ok: false, reason: e?.name || 'mic_error' });
    }
  }, [cleanupMedia, onError, onTranscript, pick, setVoiceState, stopAndTranscribe, supported]);

  // Allow Esc key to cancel active recording cleanly
  useEffect(() => {
    if (state !== 'recording') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [state, cancel]);

  return {
    state,
    elapsedSec,
    audioLevel,
    supported,
    start,
    stopAndTranscribe,
    cancel,
  };
}
