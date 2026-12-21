import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { AssistantPanel, useConversation } from "./AssistantPanel";
import { assistantApi } from "./assistant-api";
import { runAgent } from "./agent";

vi.mock("../../services/tauri", () => ({ isTauri: () => true, api: {} }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock("./agent", () => ({
  runAgent: vi.fn(),
  targetLabel: (target?: { name: string; database: string; schema: string }) =>
    target ? [target.name, target.database, target.schema].filter(Boolean).join(" / ") : "未连接数据库",
}));
vi.mock("./assistant-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./assistant-api")>();
  return {
    ...actual,
    useAssistantConfig: vi.fn(() => ({
      data: { provider: "deepseek", baseUrl: "https://api.deepseek.com", model: "deepseek-v4-pro", hasApiKey: true },
      isPending: false,
    })),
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
  useConversation.setState({ scope: "", messages: [], pending: false, error: undefined, stopped: false });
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
});
