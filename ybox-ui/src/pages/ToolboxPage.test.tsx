import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { speedTestApi, type SpeedProgress, type TransferResult, type LatencyResult } from "../components/toolbox/speed-test-api";
import { ToolboxPage } from "./ToolboxPage";

const eventMock = vi.hoisted(() => ({
  handler: undefined as ((event: { payload: SpeedProgress }) => void) | undefined,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (_name: string, handler: typeof eventMock.handler) => {
    eventMock.handler = handler;
    return () => undefined;
  }),
}));
vi.mock("qrcode", () => ({
  default: {
    toDataURL: vi.fn(async () => "data:image/png;base64,AAAA"),
    toString: vi.fn(async () => "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>"),
  },
}));
vi.mock("../services/tauri", () => ({ isTauri: () => true }));
vi.mock("../components/toolbox/speed-test-api", () => ({
  speedTestApi: { cancel: vi.fn(async () => undefined), latency: vi.fn(), download: vi.fn(), upload: vi.fn(), ipInfo: vi.fn(), openMap: vi.fn() },
}));

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  eventMock.handler = undefined;
  vi.mocked(speedTestApi.ipInfo).mockResolvedValue({
    ip: "14.119.122.133",
    family: "IPv4",
    country: "中国",
    region: "广东 珠海",
    city: null,
    isp: "电信",
    timezone: null,
    source: "ipip.net",
  });
  vi.mocked(speedTestApi.openMap).mockResolvedValue(undefined);
});

describe("ToolboxPage", () => {
  it("提供二维码、网络测速、清除端口与地址生成器工具", () => {
    render(<ToolboxPage />);
    expect(screen.getByRole("button", { name: "二维码" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "网络测速" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "清除端口" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "地址生成器" })).toBeInTheDocument();
    for (const label of ["JSON", "Base64", "URL 编码", "时间戳", "SHA-256", "UUID"]) {
      expect(screen.queryByRole("button", { name: label })).not.toBeInTheDocument();
    }
  });

  it("输入内容后实时生成二维码并可切换 PNG/SVG 格式", async () => {
    const user = userEvent.setup();
    render(<ToolboxPage />);
    expect(screen.getByText("生成后在这里预览和下载")).toBeInTheDocument();

    await user.type(screen.getByRole("textbox", { name: "二维码文本内容" }), "https://example.com");
    const image = await screen.findByRole("img", { name: "二维码预览" });
    expect(image).toHaveAttribute("src", "data:image/png;base64,AAAA");
    expect(screen.getByRole("button", { name: /下载 PNG/ })).toBeEnabled();

    await user.selectOptions(screen.getByRole("combobox", { name: "导出格式" }), "svg");
    await waitFor(() => {
      expect(screen.getByRole("img", { name: "二维码预览" }).getAttribute("src")).toContain("data:image/svg+xml");
    });
    expect(screen.getByRole("button", { name: /下载 SVG/ })).toBeEnabled();
  });

  it("自动识别并展示公网 IP 信息且支持重新识别", async () => {
    const user = userEvent.setup();
    render(<ToolboxPage />);

    await user.click(screen.getByRole("button", { name: "网络测速" }));
    expect(await screen.findByText("14.119.122.133")).toBeInTheDocument();
    expect(screen.getByText("中国 广东 珠海")).toBeInTheDocument();
    expect(screen.getByText("电信")).toBeInTheDocument();
    expect(screen.getByText("IPv4")).toBeInTheDocument();
    expect(screen.getByText("来源：ipip.net")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "在地图中查看 中国 广东 珠海" }));
    await waitFor(() => expect(speedTestApi.openMap).toHaveBeenCalledWith("中国 广东 珠海"));

    await user.click(screen.getByRole("button", { name: "重新识别" }));
    await waitFor(() => expect(speedTestApi.ipInfo).toHaveBeenCalledTimes(2));
  });

  it("支持切换默认和 Cloudflare 线路并展示分阶段测速结果", async () => {
    const user = userEvent.setup();
    vi.mocked(speedTestApi.latency).mockResolvedValue({ latencyMs: 23.45, jitterMs: 1.2, samples: 5 });
    vi.mocked(speedTestApi.download).mockResolvedValue({ mbps: 56.78, bytes: 9_112_572, elapsedMs: 250 });
    vi.mocked(speedTestApi.upload).mockResolvedValue({ mbps: 12.34, bytes: 2_097_152, elapsedMs: 250 });
    render(<ToolboxPage />);

    await user.click(screen.getByRole("button", { name: "网络测速" }));
    expect(screen.getByRole("radio", { name: /默认线路/ })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("radio", { name: /Cloudflare/ })).toHaveAttribute("aria-checked", "false");

    await user.click(screen.getByRole("radio", { name: /Cloudflare/ }));
    expect(screen.getByRole("radio", { name: /Cloudflare/ })).toHaveAttribute("aria-checked", "true");

    await user.click(screen.getByRole("button", { name: "开始测速" }));
    await waitFor(() => expect(speedTestApi.upload).toHaveBeenCalledWith("overseas", expect.any(String), false));
    expect(speedTestApi.latency).toHaveBeenCalledWith("overseas", expect.any(String));
    expect(speedTestApi.download).toHaveBeenCalledWith("overseas", expect.any(String), false);

    expect(await screen.findByText("测速完成")).toBeInTheDocument();
    expect(screen.getByText("23.45")).toBeInTheDocument();
    expect(screen.getAllByText("56.78").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("12.34")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "下载速度仪表" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "下载实时速度曲线" })).toBeInTheDocument();
    expect(localStorage.getItem("ybox.speed-test-history")).toBeNull();
    expect(screen.queryByText("最近测速")).not.toBeInTheDocument();
  });

  it("接收实时进度并驱动仪表与速度曲线", async () => {
    const user = userEvent.setup();
    vi.mocked(speedTestApi.latency).mockResolvedValue({ latencyMs: 20, jitterMs: 1, samples: 5 });
    let resolveDownload: (value: TransferResult) => void = () => undefined;
    vi.mocked(speedTestApi.download).mockImplementation(
      () => new Promise((resolve) => { resolveDownload = resolve; }),
    );
    vi.mocked(speedTestApi.upload).mockResolvedValue({ mbps: 15, bytes: 2_097_152, elapsedMs: 250 });
    render(<ToolboxPage />);

    await user.click(screen.getByRole("button", { name: "网络测速" }));
    await user.click(screen.getByRole("radio", { name: /Cloudflare/ }));
    await user.click(screen.getByRole("button", { name: "开始测速" }));
    await waitFor(() => expect(eventMock.handler).toBeTypeOf("function"));
    await waitFor(() => expect(speedTestApi.download).toHaveBeenCalledWith("overseas", expect.any(String), false));

    const runId = vi.mocked(speedTestApi.download).mock.calls[0][1];
    act(() => eventMock.handler?.({ payload: { runId: "old", stage: "download", mbps: 99.9, bytes: 1, elapsedMs: 250 } }));
    act(() => eventMock.handler?.({ payload: { runId, stage: "upload", mbps: 99.9, bytes: 1, elapsedMs: 250 } }));
    expect(screen.queryByText("99.9")).not.toBeInTheDocument();
    act(() => eventMock.handler?.({ payload: { runId, stage: "download", mbps: 88.8, bytes: 123_456, elapsedMs: 250 } }));
    expect(screen.getAllByText("88.80")).toHaveLength(2);
    act(() => eventMock.handler?.({ payload: { runId, stage: "download", mbps: 35, bytes: 200_000, elapsedMs: 420 } }));
    const chart = screen.getByRole("img", { name: "下载实时速度曲线" });
    expect(chart.querySelector("path")).toBeTruthy();
    expect(screen.getByText("峰值 88.80 Mbps")).toBeInTheDocument();
    chart.focus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByText("88.80 Mbps")).toBeInTheDocument();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByText("35.00 Mbps")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.getByText("峰值 88.80 Mbps")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "下载实时速度曲线" })).toBeInTheDocument();

    resolveDownload({ mbps: 90.5, bytes: 9_000_000, elapsedMs: 250 });
    await waitFor(() => expect(screen.getAllByText("90.50").length).toBeGreaterThan(0));
  });

  it("默认线路上传失败时保留已测结果，可重新测速并切换仪表", async () => {
    const user = userEvent.setup();
    vi.mocked(speedTestApi.latency).mockResolvedValue({ latencyMs: 10, jitterMs: 0.5, samples: 5 });
    vi.mocked(speedTestApi.download).mockResolvedValue({ mbps: 100, bytes: 1000, elapsedMs: 80 });
    vi.mocked(speedTestApi.upload).mockRejectedValueOnce(new Error("请求超时"))
      .mockResolvedValue({ mbps: 8, bytes: 524288, elapsedMs: 524 });
    render(<ToolboxPage tool="speed" />);
    await user.click(screen.getByRole("button", { name: "开始测速" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("上传测试失败");
    expect(screen.getAllByText("100.00")).toHaveLength(2);
    expect(screen.getByText("0.50")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "上传" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "重新测速" }));
    expect(await screen.findByText("测速完成")).toBeInTheDocument();
    expect(speedTestApi.upload).toHaveBeenCalledWith("domestic", expect.any(String), false);
    await user.click(screen.getByRole("button", { name: "上传" }));
    expect(screen.getByRole("img", { name: "上传速度仪表" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "上传实时速度曲线" }).querySelector("circle")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    await user.click(screen.getByRole("button", { name: "复制结果" }));
    const copied = await navigator.clipboard.readText();
    expect(copied).toContain("下载 100.00 Mbps");
    expect(copied).toContain("上传 8.00 Mbps");
    expect(copied).toContain("Jitter 0.50 ms");
    expect(copied).not.toContain("14.119.122.133");
  });

  it("测速对比只使用同线路同模式上次成功结果，失败不影响基准", async () => {
    const user = userEvent.setup();
    vi.mocked(speedTestApi.latency).mockResolvedValue({ latencyMs: 15, jitterMs: 2, samples: 5 });
    vi.mocked(speedTestApi.download).mockResolvedValue({ mbps: 60, bytes: 4194304, elapsedMs: 560 });
    vi.mocked(speedTestApi.upload).mockResolvedValue({ mbps: 10, bytes: 524288, elapsedMs: 420 });
    render(<ToolboxPage tool="speed" />);
    const run = async () => {
      await user.click(screen.getByRole("button", { name: /开始测速|重新测速/ }));
      await screen.findByText("测速完成");
    };
    const comparison = () => screen.queryByRole("group", { name: "与上次测速对比" });
    await run();
    expect(comparison()).toBeNull();
    await user.click(screen.getByRole("checkbox", { name: "省流量" }));
    expect(screen.getByText(/短样本.*512 KiB/)).toBeInTheDocument();
    vi.mocked(speedTestApi.download).mockResolvedValueOnce({ mbps: 50, bytes: 4194304, elapsedMs: 670 });
    await run();
    expect(comparison()).toBeNull();
    expect(speedTestApi.download).toHaveBeenLastCalledWith("domestic", expect.any(String), true);
    expect(speedTestApi.upload).toHaveBeenLastCalledWith("domestic", expect.any(String), true);
    await user.click(screen.getByRole("radio", { name: "Cloudflare" }));
    await run();
    expect(comparison()).toBeNull();
    await user.click(screen.getByRole("radio", { name: "默认线路" }));
    vi.mocked(speedTestApi.upload).mockRejectedValueOnce("请求超时");
    await user.click(screen.getByRole("button", { name: "开始测速" }));
    await screen.findByRole("alert");
    expect(comparison()).toBeNull();
    vi.mocked(speedTestApi.latency).mockResolvedValueOnce({ latencyMs: 12, jitterMs: 2, samples: 5 });
    await run();
    expect(comparison()).toHaveTextContent("+10.00 Mbps");
    expect(comparison()).toHaveTextContent("-3.00 ms");
    expect(comparison()).toHaveTextContent("持平");
    expect(localStorage.getItem("ybox.speed-test-history")).toBeNull();
  });

  it("Cloudflare 超时后仅在用户点击时切回默认线路", async () => {
    const user = userEvent.setup();
    vi.mocked(speedTestApi.latency).mockRejectedValueOnce("请求超时")
      .mockResolvedValue({ latencyMs: 15, jitterMs: 2, samples: 5 });
    vi.mocked(speedTestApi.download).mockResolvedValue({ mbps: 100, bytes: 1000, elapsedMs: 80 });
    vi.mocked(speedTestApi.upload).mockResolvedValue({ mbps: 10, bytes: 1000, elapsedMs: 800 });
    render(<ToolboxPage tool="speed" />);
    await user.click(screen.getByRole("radio", { name: "Cloudflare" }));
    await user.click(screen.getByRole("button", { name: "开始测速" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("请求超时");
    expect(speedTestApi.download).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "改用默认线路重试" }));
    expect(await screen.findByText("测速完成")).toBeInTheDocument();
    expect(speedTestApi.upload).toHaveBeenCalledWith("domestic", expect.any(String), false);
  });

  it("退出工具时取消上传，重新打开不会重放旧助手命令", async () => {
    vi.mocked(speedTestApi.latency).mockResolvedValue({ latencyMs: 10, jitterMs: 1, samples: 5 });
    vi.mocked(speedTestApi.download).mockResolvedValue({ mbps: 100, bytes: 1000, elapsedMs: 80 });
    vi.mocked(speedTestApi.upload).mockImplementation(() => new Promise(() => {}));
    const cmd = { id: 1, action: "start" as const };
    const { rerender } = render(<ToolboxPage tool="speed" speedCommand={cmd} />);
    await waitFor(() => expect(speedTestApi.upload).toHaveBeenCalledOnce());
    const runId = vi.mocked(speedTestApi.upload).mock.calls[0][1];
    act(() => eventMock.handler?.({ payload: { runId, stage: "upload", mbps: 3, bytes: 524288, elapsedMs: 1200 } }));
    expect(screen.getAllByText("3.00")).toHaveLength(2);
    rerender(<ToolboxPage tool="qrcode" speedCommand={cmd} />);
    expect(speedTestApi.cancel).toHaveBeenCalledWith(runId);
    rerender(<ToolboxPage tool="speed" speedCommand={cmd} />);
    expect(screen.getByText("等待测速")).toBeInTheDocument();
    expect(speedTestApi.latency).toHaveBeenCalledOnce();
  });

  it("测速过程中可以停止并保留已得结果", async () => {
    const user = userEvent.setup();
    let resolveLatency: (value: LatencyResult) => void = () => undefined;
    vi.mocked(speedTestApi.latency).mockImplementation(
      () => new Promise((resolve) => { resolveLatency = resolve; }),
    );
    render(<ToolboxPage />);

    await user.click(screen.getByRole("button", { name: "网络测速" }));
    await user.click(screen.getByRole("button", { name: "开始测速" }));
    const runId = vi.mocked(speedTestApi.latency).mock.calls[0][1];
    act(() => {
      eventMock.handler?.({ payload: { runId, stage: "latency", latencyMs: 10, samples: 1 } });
      eventMock.handler?.({ payload: { runId, stage: "latency", latencyMs: 13, samples: 2 } });
    });
    expect(screen.getByText("3.00")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "省流量" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "取消测速" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "取消测速" }));
    expect(screen.getByRole("button", { name: "重新测速" })).toBeEnabled();
    expect(speedTestApi.cancel).toHaveBeenCalledWith(vi.mocked(speedTestApi.latency).mock.calls[0][1]);
    resolveLatency({ latencyMs: 12, jitterMs: 1, samples: 5 });
    await waitFor(() => expect(screen.getByText("已取消测速")).toBeInTheDocument());
    expect(speedTestApi.download).not.toHaveBeenCalled();
    expect(screen.queryByText("12.00")).not.toBeInTheDocument();
  });
});
