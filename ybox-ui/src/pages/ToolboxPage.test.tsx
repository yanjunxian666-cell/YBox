import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { speedTestApi } from "../components/toolbox/speed-test-api";
import { ToolboxPage } from "./ToolboxPage";

const eventMock = vi.hoisted(() => ({
  handler: undefined as ((event: { payload: { runId: string; stage: "download" | "upload"; mbps: number; bytes: number } }) => void) | undefined,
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
  it("只保留二维码和 Wi-Fi 测速两个工具", () => {
    render(<ToolboxPage />);
    expect(screen.getByRole("button", { name: "二维码" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Wi-Fi 测速" })).toBeInTheDocument();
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

    await user.click(screen.getByRole("button", { name: "Wi-Fi 测速" }));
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

  it("支持切换国内和国外节点并展示分阶段测速结果", async () => {
    const user = userEvent.setup();
    vi.mocked(speedTestApi.latency).mockResolvedValue({ latencyMs: 23.45, jitterMs: 1.2 });
    vi.mocked(speedTestApi.download).mockResolvedValue({ mbps: 56.78, bytes: 9_112_572 });
    vi.mocked(speedTestApi.upload).mockResolvedValue({ mbps: 12.34, bytes: 2_097_152 });
    render(<ToolboxPage />);

    await user.click(screen.getByRole("button", { name: "Wi-Fi 测速" }));
    expect(screen.getByRole("radio", { name: /国内节点/ })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("radio", { name: /国外节点/ })).toHaveAttribute("aria-checked", "false");

    await user.click(screen.getByRole("radio", { name: /国外节点/ }));
    expect(screen.getByRole("radio", { name: /国外节点/ })).toHaveAttribute("aria-checked", "true");

    await user.click(screen.getByRole("button", { name: "开始测速" }));
    await waitFor(() => expect(speedTestApi.upload).toHaveBeenCalledWith("overseas", expect.any(String)));
    expect(speedTestApi.latency).toHaveBeenCalledWith("overseas", expect.any(String));
    expect(speedTestApi.download).toHaveBeenCalledWith("overseas", expect.any(String));

    expect(await screen.findByText("当前节点：国外节点")).toBeInTheDocument();
    expect(screen.getByText("23.5")).toBeInTheDocument();
    expect(screen.getAllByText("56.78").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("12.34")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "下载速度仪表" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "实时速度曲线" })).toBeInTheDocument();
    expect(localStorage.getItem("ybox.speed-test-history")).toBeNull();
    expect(screen.queryByText("最近测速")).not.toBeInTheDocument();
  });

  it("接收实时进度并驱动仪表与速度曲线", async () => {
    const user = userEvent.setup();
    vi.mocked(speedTestApi.latency).mockResolvedValue({ latencyMs: 20, jitterMs: 1 });
    let resolveDownload: (value: { mbps: number; bytes: number }) => void = () => undefined;
    vi.mocked(speedTestApi.download).mockImplementation(
      () => new Promise((resolve) => { resolveDownload = resolve; }),
    );
    vi.mocked(speedTestApi.upload).mockResolvedValue({ mbps: 15, bytes: 2_097_152 });
    render(<ToolboxPage />);

    await user.click(screen.getByRole("button", { name: "Wi-Fi 测速" }));
    await user.click(screen.getByRole("radio", { name: /国外节点/ }));
    await user.click(screen.getByRole("button", { name: "开始测速" }));
    await waitFor(() => expect(eventMock.handler).toBeTypeOf("function"));
    await waitFor(() => expect(speedTestApi.download).toHaveBeenCalledWith("overseas", expect.any(String)));

    const runId = vi.mocked(speedTestApi.download).mock.calls[0][1];
    act(() => eventMock.handler?.({ payload: { runId: "old", stage: "download", mbps: 99.9, bytes: 1 } }));
    act(() => eventMock.handler?.({ payload: { runId, stage: "upload", mbps: 99.9, bytes: 1 } }));
    expect(screen.queryByText("99.9")).not.toBeInTheDocument();
    act(() => eventMock.handler?.({ payload: { runId, stage: "download", mbps: 88.8, bytes: 123_456 } }));
    expect(screen.getByText("88.8")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "实时速度曲线" })).toBeInTheDocument();

    resolveDownload({ mbps: 90.5, bytes: 9_000_000 });
    await waitFor(() => expect(screen.getAllByText("90.5").length).toBeGreaterThan(0));
  });

  it("国内节点默认选中且展示上传不可用的说明", async () => {
    const user = userEvent.setup();
    vi.mocked(speedTestApi.latency).mockResolvedValue({ latencyMs: 10, jitterMs: 0.5 });
    vi.mocked(speedTestApi.download).mockResolvedValue({ mbps: 100, bytes: 1000 });
    render(<ToolboxPage />);

    await user.click(screen.getByRole("button", { name: "Wi-Fi 测速" }));
    await user.click(screen.getByRole("button", { name: "开始测速" }));
    await waitFor(() => expect(speedTestApi.download).toHaveBeenCalledWith("domestic", expect.any(String)));
    expect(await screen.findByText(/国内节点暂未提供上传测试/)).toBeInTheDocument();
    expect(speedTestApi.upload).not.toHaveBeenCalled();
    expect(screen.getByText("抖动 0.5 ms")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "上传" })).toBeDisabled();
  });

  it("主节点不可用时明确标注小包结果并独立缩放上传仪表", async () => {
    const user = userEvent.setup();
    vi.mocked(speedTestApi.latency).mockResolvedValue({ latencyMs: 22, jitterMs: 2, samples: 4 });
    vi.mocked(speedTestApi.download).mockResolvedValue({ mbps: 200, bytes: 10485760 });
    vi.mocked(speedTestApi.upload).mockResolvedValue({ mbps: 0.21, bytes: 24576, smallSample: true });
    render(<ToolboxPage />);
    await user.click(screen.getByRole("button", { name: "Wi-Fi 测速" }));
    await user.click(screen.getByRole("radio", { name: /国外节点/ }));
    await user.click(screen.getByRole("button", { name: "开始测速" }));
    expect(await screen.findByText("上传（小包参考）")).toBeInTheDocument();
    expect(screen.getByText("延迟有效样本 4/5")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "上传" }));
    expect(screen.getByText("小包上传参考")).toBeInTheDocument();
    expect(screen.getByText("10 Mbps")).toBeInTheDocument();
  });

  it("测速过程中可以停止并保留已得结果", async () => {
    const user = userEvent.setup();
    let resolveLatency: (value: { latencyMs: number; jitterMs: number }) => void = () => undefined;
    vi.mocked(speedTestApi.latency).mockImplementation(
      () => new Promise((resolve) => { resolveLatency = resolve; }),
    );
    render(<ToolboxPage />);

    await user.click(screen.getByRole("button", { name: "Wi-Fi 测速" }));
    await user.click(screen.getByRole("button", { name: "开始测速" }));
    expect(screen.getByRole("button", { name: "停止测速" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "停止测速" }));
    expect(screen.getByRole("button", { name: "开始测速" })).toBeEnabled();
    expect(speedTestApi.cancel).toHaveBeenCalledWith(vi.mocked(speedTestApi.latency).mock.calls[0][1]);
    resolveLatency({ latencyMs: 12, jitterMs: 1 });
    await waitFor(() => expect(screen.getByText("已停止测速")).toBeInTheDocument());
    expect(speedTestApi.download).not.toHaveBeenCalled();
    expect(screen.queryByText("12.0")).not.toBeInTheDocument();
  });
});
