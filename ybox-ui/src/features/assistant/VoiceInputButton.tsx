import { useEffect, useRef, useState } from "react";
import { LoaderCircle, Mic, Square } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { isTauri } from "@/services/tauri";
import { assistantApi, assistantError, type AssistantConfig } from "./assistant-api";

export type VoiceStatus = "idle" | "requesting" | "recording" | "transcribing";

export interface VoiceInputState {
  status: VoiceStatus;
  seconds: number;
  level: number;
  pendingSegments: number;
}

export interface VoiceInputControls {
  stop: () => void;
  cancel: () => void;
}

interface RecordingSession {
  stream: MediaStream;
  context: AudioContext;
  source: MediaStreamAudioSourceNode;
  processor: ScriptProcessorNode;
  mute: GainNode;
  sampleRate: number;
  timer: number;
  totalSamples: number;
  segmentChunks: Float32Array[];
  segmentTotal: number;
  segmentHasSpeech: boolean;
  silenceSamples: number;
  level: number;
  noiseFloor: number;
  pendingSegments: number;
  enqueuedSegments: number;
  producedSegments: number;
  errorShown: boolean;
  chain: Promise<void>;
  cancelled: boolean;
  released: boolean;
  stopping: boolean;
}

const TARGET_SAMPLE_RATE = 16000;
const MAX_RECORD_SECONDS = 120;
const MIN_RECORD_SECONDS = 0.35;
const MIN_SEGMENT_SECONDS = 0.2;
const SILENCE_GAP_SECONDS = 0.55;
const SHORT_PAUSE_SECONDS = 0.2;
const SHORT_PAUSE_MIN_SEGMENT_SECONDS = 1.6;
const MAX_SEGMENT_SECONDS = 5;
const PREROLL_SECONDS = 0.35;
const SPEECH_RMS_THRESHOLD = 0.006;
const NOISE_CEILING = 0.012;
const MAX_SPEECH_THRESHOLD = 0.014;
const LEVEL_INTERVAL_MS = 120;
const BASE64_CHUNK = 0x8000;

export function formatVoiceClock(seconds: number) {
  const value = Math.max(0, Math.floor(seconds));
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
}

function mergeChunks(chunks: Float32Array[], total: number) {
  const merged = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged;
}

export function downsampleTo16k(samples: Float32Array, inputRate: number) {
  if (inputRate === TARGET_SAMPLE_RATE || samples.length === 0) return samples;
  const ratio = inputRate / TARGET_SAMPLE_RATE;
  const length = Math.max(1, Math.floor(samples.length / ratio));
  const output = new Float32Array(length);
  for (let index = 0; index < length; index += 1) {
    const start = Math.floor(index * ratio);
    const end = Math.max(start + 1, Math.min(samples.length, Math.floor((index + 1) * ratio)));
    let sum = 0;
    for (let sample = start; sample < end && sample < samples.length; sample += 1) {
      sum += samples[sample];
    }
    output[index] = sum / Math.max(1, end - start);
  }
  return output;
}

function writeAscii(view: DataView, offset: number, value: string) {
  for (let index = 0; index < value.length; index += 1) {
    view.setUint8(offset + index, value.charCodeAt(index));
  }
}

export function encodeVoiceWav(samples: Float32Array) {
  const dataBytes = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, TARGET_SAMPLE_RATE, true);
  view.setUint32(28, TARGET_SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, dataBytes, true);
  let offset = 44;
  for (const sample of samples) {
    const clamped = Math.max(-1, Math.min(1, sample));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }
  return new Uint8Array(buffer);
}

function bytesToBase64(bytes: Uint8Array) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + BASE64_CHUNK));
  }
  return btoa(binary);
}

function browserLanguage() {
  const primary = navigator.language?.split(/[-_]/)[0]?.toLowerCase() ?? "";
  return /^[a-z]{2,3}$/.test(primary) ? primary : undefined;
}

function microphoneError(reason: unknown) {
  const name = reason instanceof DOMException ? reason.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "麦克风权限被拒绝，请在系统设置中允许 YBox 使用麦克风";
  }
  if (name === "NotFoundError") return "未检测到可用的麦克风设备";
  if (name === "NotReadableError") return "麦克风可能正被其他应用占用";
  if (name === "OverconstrainedError") return "当前麦克风不支持录音所需的参数";
  return assistantError(reason);
}

function releaseSession(session: RecordingSession) {
  if (session.released) return;
  session.released = true;
  window.clearInterval(session.timer);
  try {
    session.processor.onaudioprocess = null;
    session.processor.disconnect();
  } catch {
    // Ignore nodes that were already disconnected.
  }
  try {
    session.source.disconnect();
  } catch {
    // Ignore nodes that were already disconnected.
  }
  try {
    session.mute.disconnect();
  } catch {
    // Ignore nodes that were already disconnected.
  }
  for (const track of session.stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore tracks that were already stopped.
    }
  }
  void session.context.close().catch(() => undefined);
}

function trimLeadingSilence(session: RecordingSession, keepSamples: number) {
  while (
    session.segmentChunks.length > 1
    && session.segmentTotal - session.segmentChunks[0].length >= keepSamples
  ) {
    const removed = session.segmentChunks.shift();
    session.segmentTotal -= removed?.length ?? 0;
  }
}

function takeSegment(session: RecordingSession) {
  if (session.segmentTotal === 0) return null;
  const segment = {
    chunks: session.segmentChunks,
    total: session.segmentTotal,
    hasSpeech: session.segmentHasSpeech,
  };
  session.segmentChunks = [];
  session.segmentTotal = 0;
  session.segmentHasSpeech = false;
  session.silenceSamples = 0;
  return segment;
}

export function VoiceInputButton({
  config,
  disabled = false,
  onTranscript,
  onStateChange,
  onControls,
  showCancel = true,
}: {
  config: AssistantConfig;
  disabled?: boolean;
  onTranscript: (text: string) => void;
  onStateChange?: (state: VoiceInputState) => void;
  onControls?: (controls: VoiceInputControls | null) => void;
  showCancel?: boolean;
}) {
  const [status, setStatus] = useState<VoiceStatus>("idle");
  const [seconds, setSeconds] = useState(0);
  const [level, setLevel] = useState(0);
  const [pendingSegments, setPendingSegments] = useState(0);
  const statusRef = useRef<VoiceStatus>("idle");
  const sessionRef = useRef<RecordingSession | null>(null);
  const mountedRef = useRef(true);
  const configRef = useRef(config);
  const onTranscriptRef = useRef(onTranscript);
  const onStateChangeRef = useRef(onStateChange);
  const onControlsRef = useRef(onControls);
  const controlsRef = useRef<VoiceInputControls>({ stop: () => undefined, cancel: () => undefined });
  configRef.current = config;
  onTranscriptRef.current = onTranscript;
  onStateChangeRef.current = onStateChange;
  onControlsRef.current = onControls;

  function updateStatus(next: VoiceStatus) {
    statusRef.current = next;
    if (mountedRef.current) setStatus(next);
  }

  function isStatus(expected: VoiceStatus) {
    return statusRef.current === expected;
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const session = sessionRef.current;
      sessionRef.current = null;
      if (session) {
        session.cancelled = true;
        releaseSession(session);
      }
      statusRef.current = "idle";
    };
  }, []);

  useEffect(() => {
    onStateChangeRef.current?.({ status, seconds, level, pendingSegments });
  }, [status, seconds, level, pendingSegments]);

  useEffect(() => {
    if (status === "recording") {
      onControlsRef.current?.({
        stop: () => controlsRef.current.stop(),
        cancel: () => controlsRef.current.cancel(),
      });
    } else {
      onControlsRef.current?.(null);
    }
    return () => {
      onControlsRef.current?.(null);
    };
  }, [status]);

  function enqueueSegment(session: RecordingSession, segment: { chunks: Float32Array[]; total: number; hasSpeech: boolean }) {
    const duration = session.sampleRate > 0 ? segment.total / session.sampleRate : 0;
    if (!segment.hasSpeech || duration < MIN_SEGMENT_SECONDS) return false;
    const samples = downsampleTo16k(mergeChunks(segment.chunks, segment.total), session.sampleRate);
    const audioBase64 = bytesToBase64(encodeVoiceWav(samples));
    const language = browserLanguage();
    const configSnapshot = configRef.current;
    session.enqueuedSegments += 1;
    session.pendingSegments += 1;
    if (mountedRef.current && !session.cancelled) setPendingSegments(session.pendingSegments);
    session.chain = session.chain.then(async () => {
      try {
        if (session.cancelled) return;
        const text = (await assistantApi.transcribe(configSnapshot, audioBase64, language)).trim();
        if (!session.cancelled && mountedRef.current && text) {
          session.producedSegments += 1;
          onTranscriptRef.current(text);
        }
      } catch (reason) {
        if (!session.cancelled && mountedRef.current && !session.errorShown) {
          session.errorShown = true;
          toast.error("语音识别失败", { description: assistantError(reason) });
        }
      } finally {
        session.pendingSegments = Math.max(0, session.pendingSegments - 1);
        if (mountedRef.current && !session.cancelled) setPendingSegments(session.pendingSegments);
      }
    });
    return true;
  }

  async function startRecording() {
    if (!isTauri()) {
      toast.error("语音输入需要在 YBox 桌面应用中使用");
      return;
    }
    const mediaDevices = navigator.mediaDevices;
    const AudioContextClass = window.AudioContext
      ?? (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!mediaDevices?.getUserMedia || !AudioContextClass) {
      toast.error("当前环境不支持语音输入");
      return;
    }
    if (statusRef.current !== "idle") return;
    updateStatus("requesting");
    let stream: MediaStream | null = null;
    let context: AudioContext | null = null;
    let resumeAudio: Promise<unknown> = Promise.resolve();
    try {
      // Create and resume the context before awaiting the permission prompt so the click gesture is preserved.
      context = new AudioContextClass();
      resumeAudio = context.resume().catch(() => undefined);
      stream = await mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (!mountedRef.current || !isStatus("requesting")) {
        for (const track of stream.getTracks()) track.stop();
        void context.close().catch(() => undefined);
        return;
      }
      await resumeAudio;
      if (context.state !== "running") {
        try {
          await context.resume();
        } catch {
          // Report a clear error below when the context is still suspended.
        }
      }
      if (context.state !== "running") throw new Error("音频输入设备未能启动");
      const source = context.createMediaStreamSource(stream);
      const processor = context.createScriptProcessor(4096, 1, 1);
      const mute = context.createGain();
      mute.gain.value = 0;
      const session: RecordingSession = {
        stream,
        context,
        source,
        processor,
        mute,
        sampleRate: context.sampleRate || TARGET_SAMPLE_RATE,
        timer: 0,
        totalSamples: 0,
        segmentChunks: [],
        segmentTotal: 0,
        segmentHasSpeech: false,
        silenceSamples: 0,
        level: 0,
        noiseFloor: 0.002,
        pendingSegments: 0,
        enqueuedSegments: 0,
        producedSegments: 0,
        errorShown: false,
        chain: Promise.resolve(),
        cancelled: false,
        released: false,
        stopping: false,
      };
      const prerollSamples = Math.round(PREROLL_SECONDS * session.sampleRate);
      processor.onaudioprocess = (event) => {
        if (sessionRef.current !== session) return;
        const input = event.inputBuffer.getChannelData(0);
        if (!input.length) return;
        const frame = new Float32Array(input);
        session.totalSamples += frame.length;
        let sum = 0;
        for (let index = 0; index < frame.length; index += 1) {
          sum += frame[index] * frame[index];
        }
        const rms = Math.sqrt(sum / frame.length);
        session.level = Math.max(rms, session.level * 0.78);
        if (rms <= NOISE_CEILING) {
          session.noiseFloor = session.noiseFloor * 0.85 + rms * 0.15;
        }
        const threshold = Math.min(
          MAX_SPEECH_THRESHOLD,
          Math.max(SPEECH_RMS_THRESHOLD, session.noiseFloor * 2.2),
        );
        const speech = rms >= threshold;
        session.segmentChunks.push(frame);
        session.segmentTotal += frame.length;
        if (speech) {
          session.segmentHasSpeech = true;
          session.silenceSamples = 0;
        } else if (session.segmentHasSpeech) {
          session.silenceSamples += frame.length;
        } else {
          trimLeadingSilence(session, prerollSamples);
        }
        const segmentSeconds = session.segmentTotal / session.sampleRate;
        const silenceSeconds = session.silenceSamples / session.sampleRate;
        const shouldCut = session.segmentHasSpeech && (
          silenceSeconds >= SILENCE_GAP_SECONDS
          || (silenceSeconds >= SHORT_PAUSE_SECONDS && segmentSeconds >= SHORT_PAUSE_MIN_SEGMENT_SECONDS)
          || segmentSeconds >= MAX_SEGMENT_SECONDS
        );
        if (shouldCut) {
          const segment = takeSegment(session);
          if (segment) enqueueSegment(session, segment);
        }
        if (session.totalSamples / session.sampleRate >= MAX_RECORD_SECONDS && !session.stopping) {
          session.stopping = true;
          void stopRecording(session);
        }
      };
      sessionRef.current = session;
      source.connect(processor);
      processor.connect(mute);
      mute.connect(context.destination);
      session.timer = window.setInterval(() => {
        if (!mountedRef.current || sessionRef.current !== session) return;
        const elapsed = session.sampleRate > 0 ? session.totalSamples / session.sampleRate : 0;
        setSeconds(Math.min(MAX_RECORD_SECONDS, Math.floor(elapsed)));
        setLevel(Math.min(1, Math.max(0, session.level * 4)));
        if (elapsed >= MAX_RECORD_SECONDS && !session.stopping) {
          session.stopping = true;
          void stopRecording(session);
        }
      }, LEVEL_INTERVAL_MS);
      if (!mountedRef.current || !isStatus("requesting")) {
        sessionRef.current = null;
        session.cancelled = true;
        releaseSession(session);
        return;
      }
      setSeconds(0);
      setLevel(0);
      setPendingSegments(0);
      updateStatus("recording");
    } catch (reason) {
      const session = sessionRef.current;
      if (session) {
        sessionRef.current = null;
        session.cancelled = true;
        releaseSession(session);
      } else {
        if (context) void context.close().catch(() => undefined);
        if (stream) for (const track of stream.getTracks()) track.stop();
      }
      updateStatus("idle");
      if (mountedRef.current) toast.error("无法开始录音", { description: microphoneError(reason) });
    }
  }

  async function stopRecording(expected?: RecordingSession) {
    const session = sessionRef.current;
    if (!session || statusRef.current !== "recording" || (expected && expected !== session)) return;
    sessionRef.current = null;
    session.stopping = true;
    releaseSession(session);
    setLevel(0);
    const duration = session.sampleRate > 0 ? session.totalSamples / session.sampleRate : 0;
    setSeconds(Math.max(0, Math.floor(duration)));
    const leftover = takeSegment(session);
    const queuedFinal = leftover ? enqueueSegment(session, leftover) : false;
    if (session.enqueuedSegments === 0) {
      updateStatus("idle");
      setPendingSegments(0);
      setSeconds(0);
      if (session.totalSamples === 0 || duration < MIN_RECORD_SECONDS) {
        toast.info("录音时间太短，请重试");
      } else {
        toast.info("没有检测到语音，请靠近麦克风重试");
      }
      return;
    }
    const notifyIfEmpty = () => {
      if (session.enqueuedSegments > 0 && session.producedSegments === 0 && !session.errorShown) {
        toast.info("没有识别到语音内容");
      }
    };
    if (queuedFinal || session.pendingSegments > 0) {
      updateStatus("transcribing");
      setPendingSegments(session.pendingSegments);
      await session.chain;
      if (!mountedRef.current || session.cancelled) return;
      if (isStatus("transcribing")) {
        updateStatus("idle");
        setPendingSegments(0);
        setSeconds(0);
      }
      notifyIfEmpty();
    } else {
      updateStatus("idle");
      setPendingSegments(0);
      setSeconds(0);
      notifyIfEmpty();
    }
  }

  function cancelRecording() {
    const session = sessionRef.current;
    if (!session) return;
    session.cancelled = true;
    sessionRef.current = null;
    releaseSession(session);
    setSeconds(0);
    setLevel(0);
    setPendingSegments(0);
    updateStatus("idle");
  }

  function handleClick() {
    if (status === "recording") void stopRecording();
    else if (status === "idle") void startRecording();
  }

  controlsRef.current = {
    stop: () => { void stopRecording(); },
    cancel: cancelRecording,
  };

  const busy = status === "requesting" || status === "transcribing";
  const recording = status === "recording";
  const label = recording
    ? "停止录音"
    : status === "requesting"
      ? "正在请求麦克风权限"
      : status === "transcribing"
        ? "正在识别语音"
        : "语音输入";
  const title = recording
    ? "点击停止并完成转写"
    : status === "requesting"
      ? "正在请求麦克风权限…"
      : status === "transcribing"
        ? "正在完成语音转写…"
        : "实时语音输入（说话时自动转写并写入输入框，录音会发送到当前 AI 服务转写）";

  return (
    <>
      <button
        type="button"
        aria-label={label}
        aria-pressed={recording}
        title={title}
        disabled={busy || (disabled && !recording)}
        onClick={handleClick}
        className={cn(
          "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2 text-caption transition-all disabled:opacity-50",
          recording
            ? "bg-danger-soft font-medium text-danger ring-1 ring-inset ring-danger/20"
            : status === "transcribing"
              ? "bg-primary-soft text-primary"
              : "text-muted-foreground hover:bg-muted hover:text-foreground",
        )}
      >
        {status === "requesting" || status === "transcribing" ? (
          <LoaderCircle className="size-3.5 animate-spin" />
        ) : recording ? (
          <>
            <span className="relative flex size-2 shrink-0" aria-hidden="true">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-danger opacity-50" />
              <span className="relative inline-flex size-2 rounded-full bg-danger" />
            </span>
            <span className="tabular-nums">{formatVoiceClock(seconds)}</span>
            <Square className="size-2.5 fill-current opacity-70" />
          </>
        ) : (
          <Mic className="size-3.5" />
        )}
        {status === "requesting" ? (
          <span>请求麦克风</span>
        ) : status === "transcribing" ? (
          <span>识别中</span>
        ) : recording ? null : (
          <span>语音</span>
        )}
      </button>
      {recording && showCancel && (
        <button
          type="button"
          aria-label="取消录音"
          title="取消本次录音"
          onClick={cancelRecording}
          className="inline-flex h-7 shrink-0 items-center rounded-lg px-2 text-caption text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          取消
        </button>
      )}
    </>
  );
}
