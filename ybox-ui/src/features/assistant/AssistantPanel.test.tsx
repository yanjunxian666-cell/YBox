import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { AssistantPanel, useConversation } from "./AssistantPanel";
import { assistantApi, useAssistantConfig } from "./assistant-api";
import { runAgent } from "./agent";

vi.mock("@/services/tauri", () => ({ isTauri: () => true, api: {} }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock("./VoiceInputButton", () => ({
  VoiceInputButton: ({ onTranscript }: { onTranscript: (text: string) => void }) => (
    <button
      type="button"
      onClick={() => {
        onTranscript("第一句");
        onTranscript("第二句");
      }}
    >
      语音输入
    </button>
  ),
  formatVoiceClock: (seconds: number) => `0:${String(seconds).padStart(2, "0")}`,
}));
vi.mock("./agent", () => ({
  runAgent: vi.fn(),
  targetLabel: (target?: { name: string; database: string; schema: string }) =>
    target ? [target.name, target.database, target.schema].filter(Boolean).join(" / ") : "未连接数据库",
}));
vi.mock("./assistant-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./assistant-api")>();
  return {
    ...actual,
    useAssistantConfig: vi.fn(),
    assistantApi: {
      ...actual.assistantApi,
      listModels: vi.fn(async () => []),
      send: vi.fn(),
      cancel: vi.fn(async () => undefined),
      saveConfig: vi.fn(),
      transcribe: vi.fn(async () => "语音识别结果"),
    },
  };
});

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <AssistantPanel onConfigure={vi.fn()} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  useConversation.setState({ scope: "", messages: [], pending: false, streaming: undefined, error: undefined, stopped: false });
  vi.mocked(useAssistantConfig).mockReturnValue({
    data: { provider: "deepseek", baseUrl: "https://api.deepseek.com", model: "deepseek-v4-pro", hasApiKey: true },
    isPending: false,
  } as unknown as ReturnType<typeof useAssistantConfig>);
  vi.mocked(assistantApi.listModels).mockResolvedValue([]);
  vi.mocked(assistantApi.cancel).mockResolvedValue(undefined);
  vi.mocked(assistantApi.send).mockReset();
  vi.mocked(runAgent).mockReset();
});

describe("AssistantPanel", () => {
  it("支持 Enter 发送、Shift+Enter 换行并以 Markdown 展示回复", async () => {
    const user = userEvent.setup();
    vi.mocked(assistantApi.send).mockResolvedValue([
      "## 查询结果",
      "",
      "- 第一项 **加粗**",
      "- 第二项 `code`",
      "",
      "> 提示内容",
      "",
      "```sql",
      "select 1;",
      "```",
    ].join("\n"));
    renderPanel();

    expect(screen.getByRole("button", { name: "语音输入" })).toBeInTheDocument();
    const input = screen.getByRole("textbox", { name: "给 AI 的消息" });
    await user.type(input, "帮我看看");
    await user.keyboard("{Shift>}{Enter}{/Shift}");
    await user.type(input, "补充");
    expect(assistantApi.send).not.toHaveBeenCalled();
    expect(input).toHaveValue("帮我看看\n补充");

    await user.keyboard("{Enter}");
    await waitFor(() => expect(assistantApi.send).toHaveBeenCalledTimes(1));
    expect(assistantApi.send).toHaveBeenCalledWith(
      expect.objectContaining({ model: "deepseek-v4-pro" }),
      [{ role: "user", content: "帮我看看\n补充" }],
      false,
      expect.any(String),
      expect.any(Function),
      expect.any(Function),
    );

    expect(await screen.findByText("查询结果")).toBeInTheDocument();
    expect(screen.getByText("加粗").tagName).toBe("STRONG");
    expect(screen.getByText("加粗").closest("li")).toHaveTextContent("第一项 加粗");
    expect(screen.getByText("code").tagName).toBe("CODE");
    expect(screen.getByText("提示内容")).toBeInTheDocument();
    expect(screen.getByText("select 1;")).toBeInTheDocument();
  });

  it("点击推荐问题会直接发送", async () => {
    const user = userEvent.setup();
    vi.mocked(assistantApi.send).mockResolvedValue("好的");
    renderPanel();

    await user.click(screen.getByRole("button", { name: "帮我写一条统计每日新增用户的 SQL" }));
    await waitFor(() => expect(assistantApi.send).toHaveBeenCalledTimes(1));
    expect(vi.mocked(assistantApi.send).mock.calls[0][1]).toEqual([
      { role: "user", content: "帮我写一条统计每日新增用户的 SQL" },
    ]);
    expect(await screen.findByText("好的")).toBeInTheDocument();
  });

  it("支持 Markdown 表格与流式未闭合代码块", async () => {
    const user = userEvent.setup();
    vi.mocked(assistantApi.send).mockResolvedValue([
      "| 名称 | 数量 |",
      "| --- | ---: |",
      "| users | 12 |",
      "| orders | 30 |",
      "",
      "```sql",
      "select count(*) from users;",
    ].join("\n"));
    renderPanel();
    await user.type(screen.getByRole("textbox", { name: "给 AI 的消息" }), "统计一下");
    await user.keyboard("{Enter}");

    const table = await screen.findByRole("table");
    expect(within(table).getByText("名称")).toBeInTheDocument();
    expect(within(table).getByText("users")).toBeInTheDocument();
    expect(within(table).getByText("30")).toBeInTheDocument();
    expect(screen.getByText("select count(*) from users;")).toBeInTheDocument();
  });

  it("普通对话流式增量会实时展示并在完成后归入消息", async () => {
    const user = userEvent.setup();
    let pushDelta: (delta: string) => void = () => undefined;
    let pushReasoning: (delta: string) => void = () => undefined;
    let resolveSend: (text: string) => void = () => undefined;
    vi.mocked(assistantApi.send).mockImplementation((_config, _messages, _agent, _requestId, onDelta, onReasoning) => {
      pushDelta = onDelta ?? (() => undefined);
      pushReasoning = onReasoning ?? (() => undefined);
      return new Promise<string>((resolve) => { resolveSend = resolve; });
    });
    renderPanel();
    await user.type(screen.getByRole("textbox", { name: "给 AI 的消息" }), "介绍一下流式输出");
    await user.keyboard("{Enter}");
    expect(await screen.findByText("正在等待模型回复…")).toBeInTheDocument();

    act(() => { pushReasoning("先分析问题"); });
    expect(await screen.findByText("先分析问题")).toBeInTheDocument();
    expect(screen.getByText("正在思考…")).toBeInTheDocument();

    act(() => { pushDelta("正在"); pushDelta("生成"); });
    expect(await screen.findByText("正在生成")).toBeInTheDocument();
    expect(screen.getByText("正在生成回复…")).toBeInTheDocument();

    await act(async () => { resolveSend("正在生成，完成。"); });
    expect(await screen.findByText("正在生成，完成。")).toBeInTheDocument();
    expect(screen.getByText("思考过程")).toBeInTheDocument();
    expect(screen.getByText("先分析问题")).toBeInTheDocument();
    expect(screen.queryByText("正在生成回复…")).not.toBeInTheDocument();
  });

  it("普通对话支持停止生成并展示中性提示", async () => {
    const user = userEvent.setup();
    let rejectRequest: (reason?: unknown) => void = () => undefined;
    vi.mocked(assistantApi.send).mockImplementation(() => new Promise((_resolve, reject) => {
      rejectRequest = reject;
    }));
    vi.mocked(assistantApi.cancel).mockImplementation(async () => {
      rejectRequest(new Error("AI 请求已取消"));
    });
    renderPanel();

    await user.type(screen.getByRole("textbox", { name: "给 AI 的消息" }), "写一段介绍");
    await user.keyboard("{Enter}");
    const stop = await screen.findByRole("button", { name: "停止生成" });
    const requestId = vi.mocked(assistantApi.send).mock.calls[0][3];
    await user.click(stop);

    await waitFor(() => expect(assistantApi.cancel).toHaveBeenCalledWith(requestId));
    expect(await screen.findByText("已停止生成")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
  });

  it("停止生成时保留已输出的部分回复并支持重新生成", async () => {
    const user = userEvent.setup();
    let pushDelta: (delta: string) => void = () => undefined;
    let rejectRequest: (reason?: unknown) => void = () => undefined;
    vi.mocked(assistantApi.send).mockImplementation((_config, _messages, _agent, _requestId, onDelta) => {
      pushDelta = onDelta ?? (() => undefined);
      return new Promise<string>((_resolve, reject) => { rejectRequest = reject; });
    });
    vi.mocked(assistantApi.cancel).mockImplementation(async () => {
      rejectRequest(new Error("AI 请求已取消"));
    });
    renderPanel();

    await user.type(screen.getByRole("textbox", { name: "给 AI 的消息" }), "写一段长回答");
    await user.keyboard("{Enter}");
    expect(await screen.findByText("正在等待模型回复…")).toBeInTheDocument();
    act(() => { pushDelta("这是已经生成的部分内容"); });
    expect(await screen.findByText("这是已经生成的部分内容")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "停止生成" }));
    expect(await screen.findByText("已停止生成")).toBeInTheDocument();
    expect(screen.getByText("这是已经生成的部分内容")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重新生成回复" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("支持复制单条回复并重新生成最后一条普通回复", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    vi.mocked(assistantApi.send)
      .mockResolvedValueOnce("第一次回答")
      .mockResolvedValueOnce("第二次回答");
    renderPanel();

    await user.type(screen.getByRole("textbox", { name: "给 AI 的消息" }), "问题一");
    await user.keyboard("{Enter}");
    expect(await screen.findByText("第一次回答")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "复制回复" }));
    expect(writeText).toHaveBeenCalledWith("第一次回答");
    expect(toast.success).toHaveBeenCalledWith("已复制回复");

    await user.click(screen.getByRole("button", { name: "重新生成回复" }));
    await waitFor(() => expect(assistantApi.send).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("第二次回答")).toBeInTheDocument();
    expect(screen.queryByText("第一次回答")).not.toBeInTheDocument();
    expect(vi.mocked(assistantApi.send).mock.calls[1][1]).toEqual([{ role: "user", content: "问题一" }]);
  });

  it("支持编辑已发送的用户消息并重新生成后续回复", async () => {
    const user = userEvent.setup();
    vi.mocked(assistantApi.send)
      .mockResolvedValueOnce("第一次回答")
      .mockResolvedValueOnce("第二次回答");
    renderPanel();

    const input = screen.getByRole("textbox", { name: "给 AI 的消息" });
    await user.type(input, "原始问题");
    await user.keyboard("{Enter}");
    expect(await screen.findByText("第一次回答")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "编辑" }));
    expect(input).toHaveValue("原始问题");
    expect(screen.getByText(/正在编辑已发送的消息/)).toBeInTheDocument();

    await user.clear(input);
    await user.type(input, "修改后的问题");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(assistantApi.send).toHaveBeenCalledTimes(2));
    expect(vi.mocked(assistantApi.send).mock.calls[1][1]).toEqual([
      { role: "user", content: "修改后的问题" },
    ]);
    expect(await screen.findByText("第二次回答")).toBeInTheDocument();
    expect(screen.queryByText("第一次回答")).not.toBeInTheDocument();
    expect(screen.queryByText("原始问题")).not.toBeInTheDocument();
    expect(screen.queryByText(/正在编辑已发送的消息/)).not.toBeInTheDocument();
  });

  it("实时语音转写会按顺序追加到输入框", async () => {
    const user = userEvent.setup();
    renderPanel();
    const input = screen.getByRole("textbox", { name: "给 AI 的消息" });
    await user.click(screen.getByRole("button", { name: "语音输入" }));
    await waitFor(() => expect(input).toHaveValue("第一句第二句"));
  });

  it("支持模型选择器键盘导航与输入字数提示", async () => {
    const user = userEvent.setup();
    vi.mocked(assistantApi.listModels).mockResolvedValue(["deepseek-chat", "deepseek-flash"]);
    vi.mocked(assistantApi.saveConfig).mockImplementation(async (config) => ({ ...config, hasApiKey: true }));
    renderPanel();

    const input = screen.getByRole("textbox", { name: "给 AI 的消息" });
    await user.type(input, "你好");
    expect(screen.getByText("2/6000")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "选择模型" }));
    const search = await screen.findByLabelText("搜索模型");
    await screen.findByRole("menuitemradio", { name: /DeepSeek Flash/ });
    await user.click(search);
    await user.keyboard("{ArrowDown}{Enter}");
    await waitFor(() => expect(assistantApi.saveConfig).toHaveBeenCalledWith(
      expect.objectContaining({ model: "deepseek-flash" }),
    ));
  });

  it("读取 AI 配置失败时展示错误并支持重试", async () => {
    const user = userEvent.setup();
    const refetch = vi.fn(async () => undefined);
    vi.mocked(useAssistantConfig).mockReturnValue({
      data: undefined,
      isPending: false,
      isError: true,
      error: new Error("storage failed"),
      refetch,
    } as unknown as ReturnType<typeof useAssistantConfig>);
    renderPanel();

    expect(screen.getByText("读取 AI 配置失败")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("storage failed");
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(refetch).toHaveBeenCalled();
  });

  it("记住 Agent 模式并在发送后保持开启", async () => {
    const user = userEvent.setup();
    localStorage.setItem("ybox.assistant.agent", "1");
    vi.mocked(runAgent).mockResolvedValue("已完成");
    renderPanel();

    expect(screen.getByRole("button", { name: "Agent · 自动" })).toHaveAttribute("aria-pressed", "true");
    await user.type(screen.getByRole("textbox", { name: "给 AI 的消息" }), "把主题切换为暗色");
    await user.keyboard("{Enter}");

    expect(await screen.findByText("已完成")).toBeInTheDocument();
    expect(runAgent).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Agent · 自动" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Agent 执行记录 · 1 条")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "重新生成回复" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Agent · 自动" }));
    expect(localStorage.getItem("ybox.assistant.agent")).toBe("0");
  });

  it("Agent 追问时携带之前的对话文本但不含执行记录", async () => {
    const user = userEvent.setup();
    localStorage.setItem("ybox.assistant.agent", "1");
    vi.mocked(runAgent)
      .mockImplementationOnce(async (_config, _task, run) => {
        run.trace.push("SQL · select 1");
        return "第一次已完成";
      })
      .mockResolvedValueOnce("第二次已完成");
    renderPanel();
    const input = screen.getByRole("textbox", { name: "给 AI 的消息" });
    await user.type(input, "查询订单");
    await user.keyboard("{Enter}");
    expect(await screen.findByText("第一次已完成")).toBeInTheDocument();
    await waitFor(() => expect(runAgent).toHaveBeenCalledTimes(1));

    await user.type(input, "再按日期汇总");
    await user.keyboard("{Enter}");
    expect(await screen.findByText("第二次已完成")).toBeInTheDocument();
    await waitFor(() => expect(runAgent).toHaveBeenCalledTimes(2));
    expect(vi.mocked(runAgent).mock.calls[1][3]).toEqual([
      { role: "user", content: "查询订单" },
      { role: "assistant", content: "第一次已完成" },
    ]);
  });

  it("Agent 流式展示当前轮思考过程并在执行步骤时清除", async () => {
    const user = userEvent.setup();
    localStorage.setItem("ybox.assistant.agent", "1");
    let pushReasoning: ((delta: string) => void) | undefined;
    let logStep: ((line: string) => void) | undefined;
    let resolveRun: ((text: string) => void) | undefined;
    vi.mocked(runAgent).mockImplementation((_config, _task, run) => {
      pushReasoning = run.onReasoning;
      logStep = run.log;
      return new Promise<string>((resolve) => { resolveRun = resolve; });
    });
    renderPanel();
    await user.type(screen.getByRole("textbox", { name: "给 AI 的消息" }), "检查数据库");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(pushReasoning).toBeTypeOf("function"));
    expect(screen.getByText("Agent 执行记录")).toBeInTheDocument();

    act(() => { pushReasoning?.("先查看连接状态"); });
    expect(await screen.findByText("先查看连接状态")).toBeInTheDocument();
    act(() => { logStep?.("应用操作 · connections.list"); });
    await waitFor(() => expect(screen.queryByText("先查看连接状态")).not.toBeInTheDocument());

    act(() => { resolveRun?.("检查完成"); });
    expect(await screen.findByText("检查完成")).toBeInTheDocument();
  });
});
