import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { VoiceInputButton, type VoiceInputControls } from "./VoiceInputButton";
import { assistantApi } from "./assistant-api";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock("@/services/tauri", () => ({ isTauri: () => true }));
vi.mock("./assistant-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./assistant-api")>();
  return {
    ...actual,
    assistantApi: {
      ...actual.assistantApi,
      transcribe: vi.fn(),
    },
  };
});

const config = {
  provider: "deepseek" as const,
  baseUrl: "https://api.deepseek.com",
  model: "deepseek-v4-pro",
};

class FakeProcessor {
  onaudioprocess: ((event: AudioProcessingEvent) => void) | null = null;
  connect = vi.fn();
  disconnect = vi.fn();
}

let processor: FakeProcessor | null = null;
let fakeSampleRate = 48000;

class FakeAudioContext {
  state = "running";
  sampleRate = fakeSampleRate;
  destination = {};
  resume = vi.fn(async () => undefined);
  close = vi.fn(async () => undefined);
  createMediaStreamSource = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }));
  createScriptProcessor = vi.fn(() => {
    processor = new FakeProcessor();
    return processor;
  });
  createGain = vi.fn(() => ({ gain: { value: 0 }, connect: vi.fn(), disconnect: vi.fn() }));
}

function feedAudio(samples: number, amplitude: number) {
  act(() => {
    processor?.onaudioprocess?.({
      inputBuffer: { getChannelData: () => new Float32Array(samples).fill(amplitude) },
    } as unknown as AudioProcessingEvent);
  });
}

let originalAudioContext: typeof AudioContext | undefined;
let originalMediaDevices: PropertyDescriptor | undefined;
let originalLanguage: PropertyDescriptor | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  processor = null;
  fakeSampleRate = 48000;
  originalAudioContext = globalThis.AudioContext;
  originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
  originalLanguage = Object.getOwnPropertyDescriptor(navigator, "language");
  vi.stubGlobal("AudioContext", FakeAudioContext);
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] })),
    },
  });
  Object.defineProperty(navigator, "language", { configurable: true, value: "zh-CN" });
  vi.mocked(assistantApi.transcribe).mockResolvedValue("帮我统计今日订单");
});

afterEach(() => {
  vi.unstubAllGlobals();
  if (originalAudioContext) vi.stubGlobal("AudioContext", originalAudioContext);
  if (originalMediaDevices) Object.defineProperty(navigator, "mediaDevices", originalMediaDevices);
  if (originalLanguage) Object.defineProperty(navigator, "language", originalLanguage);
});

describe("VoiceInputButton", () => {
  it("录音后编码为 16kHz 单声道 WAV 并调用转写，将文字交给回调", async () => {
    const user = userEvent.setup();
    const onTranscript = vi.fn();
    render(<VoiceInputButton config={config} onTranscript={onTranscript} />);

    await user.click(screen.getByRole("button", { name: "语音输入" }));
    const stop = await screen.findByRole("button", { name: "停止录音" });
    expect(stop).toHaveAttribute("aria-pressed", "true");
    act(() => {
      processor?.onaudioprocess?.({
        inputBuffer: { getChannelData: () => new Float32Array(24000).fill(0.25) },
      } as unknown as AudioProcessingEvent);
    });
    await user.click(stop);

    await waitFor(() => expect(assistantApi.transcribe).toHaveBeenCalledTimes(1));
    const [sentConfig, audioBase64, language] = vi.mocked(assistantApi.transcribe).mock.calls[0];
    expect(sentConfig).toMatchObject(config);
    expect(language).toBe("zh");
    const bytes = Uint8Array.from(atob(audioBase64), (char) => char.charCodeAt(0));
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe("RIFF");
    expect(String.fromCharCode(...bytes.slice(8, 12))).toBe("WAVE");
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(16000);
    expect(onTranscript).toHaveBeenCalledWith("帮我统计今日订单");
    await waitFor(() => expect(screen.getByRole("button", { name: "语音输入" })).toBeInTheDocument());
  });

  it("支持取消录音且不发起转写", async () => {
    const user = userEvent.setup();
    const onTranscript = vi.fn();
    render(<VoiceInputButton config={config} onTranscript={onTranscript} />);

    await user.click(screen.getByRole("button", { name: "语音输入" }));
    await screen.findByRole("button", { name: "停止录音" });
    act(() => {
      processor?.onaudioprocess?.({
        inputBuffer: { getChannelData: () => new Float32Array(24000).fill(0.25) },
      } as unknown as AudioProcessingEvent);
    });
    await user.click(screen.getByRole("button", { name: "取消录音" }));

    expect(screen.getByRole("button", { name: "语音输入" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "停止录音" })).not.toBeInTheDocument();
    expect(assistantApi.transcribe).not.toHaveBeenCalled();
    expect(onTranscript).not.toHaveBeenCalled();
  });

  it("录音过短时不发起转写", async () => {
    const user = userEvent.setup();
    const onTranscript = vi.fn();
    render(<VoiceInputButton config={config} onTranscript={onTranscript} />);

    await user.click(screen.getByRole("button", { name: "语音输入" }));
    await user.click(await screen.findByRole("button", { name: "停止录音" }));

    await waitFor(() => expect(toast.info).toHaveBeenCalledWith("录音时间太短，请重试"));
    expect(assistantApi.transcribe).not.toHaveBeenCalled();
    expect(onTranscript).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "语音输入" })).toBeInTheDocument();
  });

  it("麦克风权限被拒绝时提示错误", async () => {
    const user = userEvent.setup();
    const denied = new DOMException("Permission denied", "NotAllowedError");
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: vi.fn(async () => { throw denied; }) },
    });
    render(<VoiceInputButton config={config} onTranscript={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "语音输入" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("无法开始录音", {
      description: expect.stringContaining("麦克风权限被拒绝"),
    }));
    expect(assistantApi.transcribe).not.toHaveBeenCalled();
  });

  it("说话停顿后自动分段转写并实时写入输入框，停止时补齐最后一段", async () => {
    const user = userEvent.setup();
    fakeSampleRate = 16000;
    vi.mocked(assistantApi.transcribe)
      .mockResolvedValueOnce("第一句")
      .mockResolvedValueOnce("第二句");
    const onTranscript = vi.fn();
    const onStateChange = vi.fn();
    render(<VoiceInputButton config={config} onTranscript={onTranscript} onStateChange={onStateChange} />);

    await user.click(screen.getByRole("button", { name: "语音输入" }));
    await screen.findByRole("button", { name: "停止录音" });

    feedAudio(8000, 0.25);
    feedAudio(12000, 0);
    await waitFor(() => expect(onTranscript).toHaveBeenCalledWith("第一句"));
    expect(assistantApi.transcribe).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "停止录音" })).toBeInTheDocument();
    const [firstConfig, firstAudio] = vi.mocked(assistantApi.transcribe).mock.calls[0];
    expect(firstConfig).toMatchObject(config);
    const bytes = Uint8Array.from(atob(firstAudio), (char) => char.charCodeAt(0));
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe("RIFF");
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(view.getUint32(24, true)).toBe(16000);

    feedAudio(8000, 0.25);
    await user.click(screen.getByRole("button", { name: "停止录音" }));
    await waitFor(() => expect(onTranscript).toHaveBeenLastCalledWith("第二句"));
    await waitFor(() => expect(screen.getByRole("button", { name: "语音输入" })).toBeInTheDocument());
    expect(assistantApi.transcribe).toHaveBeenCalledTimes(2);
    expect(onTranscript.mock.calls.map(([text]) => text)).toEqual(["第一句", "第二句"]);
  });

  it("取消录音会丢弃尚未返回的实时转写结果", async () => {
    const user = userEvent.setup();
    fakeSampleRate = 16000;
    let resolveTranscribe: (text: string) => void = () => undefined;
    vi.mocked(assistantApi.transcribe).mockImplementationOnce(
      () => new Promise<string>((resolve) => { resolveTranscribe = resolve; }),
    );
    const onTranscript = vi.fn();
    render(<VoiceInputButton config={config} onTranscript={onTranscript} />);

    await user.click(screen.getByRole("button", { name: "语音输入" }));
    await screen.findByRole("button", { name: "停止录音" });
    feedAudio(8000, 0.25);
    feedAudio(12000, 0);
    await waitFor(() => expect(assistantApi.transcribe).toHaveBeenCalledTimes(1));

    await user.click(screen.getByRole("button", { name: "取消录音" }));
    expect(screen.getByRole("button", { name: "语音输入" })).toBeInTheDocument();
    await act(async () => {
      resolveTranscribe("迟到的结果");
      await Promise.resolve();
    });
    expect(onTranscript).not.toHaveBeenCalled();
  });

  it("实时分段返回空文本时静默忽略，不弹出识别失败", async () => {
    const user = userEvent.setup();
    fakeSampleRate = 16000;
    vi.mocked(assistantApi.transcribe)
      .mockResolvedValueOnce("   ")
      .mockResolvedValueOnce("有效内容");
    const onTranscript = vi.fn();
    render(<VoiceInputButton config={config} onTranscript={onTranscript} />);

    await user.click(screen.getByRole("button", { name: "语音输入" }));
    await screen.findByRole("button", { name: "停止录音" });
    feedAudio(8000, 0.25);
    feedAudio(12000, 0);
    await waitFor(() => expect(assistantApi.transcribe).toHaveBeenCalledTimes(1));
    await act(async () => { await Promise.resolve(); });
    expect(toast.error).not.toHaveBeenCalled();
    expect(onTranscript).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "停止录音" })).toBeInTheDocument();

    feedAudio(8000, 0.25);
    await user.click(screen.getByRole("button", { name: "停止录音" }));
    await waitFor(() => expect(onTranscript).toHaveBeenCalledWith("有效内容"));
    await waitFor(() => expect(screen.getByRole("button", { name: "语音输入" })).toBeInTheDocument());
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("全程未识别到语音时在停止后给出提示", async () => {
    const user = userEvent.setup();
    fakeSampleRate = 16000;
    vi.mocked(assistantApi.transcribe).mockResolvedValue("  ");
    const onTranscript = vi.fn();
    render(<VoiceInputButton config={config} onTranscript={onTranscript} />);

    await user.click(screen.getByRole("button", { name: "语音输入" }));
    await screen.findByRole("button", { name: "停止录音" });
    feedAudio(8000, 0.25);
    await user.click(screen.getByRole("button", { name: "停止录音" }));

    await waitFor(() => expect(toast.info).toHaveBeenCalledWith("没有识别到语音内容"));
    expect(toast.error).not.toHaveBeenCalled();
    expect(onTranscript).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("button", { name: "语音输入" })).toBeInTheDocument());
  });

  it("录音时通过 onControls 暴露完成与取消控制", async () => {
    const user = userEvent.setup();
    let controls: VoiceInputControls | null = null;
    render(
      <VoiceInputButton
        config={config}
        onTranscript={vi.fn()}
        onControls={(next) => { controls = next; }}
      />,
    );

    await user.click(screen.getByRole("button", { name: "语音输入" }));
    await screen.findByRole("button", { name: "停止录音" });
    expect(controls).not.toBeNull();
    act(() => { controls?.cancel(); });
    expect(screen.getByRole("button", { name: "语音输入" })).toBeInTheDocument();
  });
});
