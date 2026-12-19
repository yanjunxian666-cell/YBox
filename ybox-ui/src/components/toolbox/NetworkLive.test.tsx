import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DiagnosticsPanel, quality, throughput, grade, wifiBand } from "./NetworkLive";
import { liveApi, type EchoReply } from "./speed-test-api";

vi.mock("../../services/tauri", () => ({ isTauri: () => true }));
vi.mock("./speed-test-api", () => ({ liveApi: { compare: vi.fn(), run: vi.fn(), stop: vi.fn(async () => undefined) } }));

const success = (ms: number, seq = 1): EchoReply => ({ seq, status: "Success", address: "127.0.0.1", ms });
const lost: EchoReply = { seq: 2, status: "TimedOut", address: null, ms: null };

describe("网络质量", () => {
  it("按实际时间差计算 Mbps，换卡、计数器重置与休眠后不产生尖峰", () => {
    const row = { index: 1, name: "WLAN", kind: "Wi-Fi", wifi: null, addresses: [], preferred: true, rx: 4, tx: 8, linkMbps: null };
    const first = { row, at: 500 };
    const next = { row: { ...row, rx: 2000004, tx: 500008 }, at: 2500 };
    expect(throughput(first, next)).toEqual({ rx: 8, tx: 2 });
    expect(throughput(first, { ...next, at: 7000 })).toBeUndefined();
    expect(throughput(first, { ...next, row: { ...row, index: 2 } })).toBeUndefined();
    expect(throughput(first, { ...next, row: { ...row, tx: 0 } })).toBeUndefined();
  });

  it("按实际频率识别频段，区分全丢包与稳定连接", () => {
    expect([2437,5180,5955,undefined].map(wifiBand)).toEqual(["2.4 GHz","5 GHz","6 GHz","频段未知"]);
    expect(grade(Array(8).fill(lost))).toBe("无法评级");
    expect(grade(Array(8).fill(success(12)))).toContain("优秀");
    expect(grade([...Array(7).fill(success(12)),lost])).toContain("较差");
  });

  it("主动对比 DNS 时保留失败响应和结果差异", async () => {
    const user=userEvent.setup();
    vi.mocked(liveApi.compare).mockResolvedValueOnce([
      {server:"223.5.5.5",ms:12,addresses:["192.0.2.1"],errors:[]},
      {server:"1.1.1.1",ms:25,addresses:["192.0.2.2"],errors:["AAAA 超时"]},
    ]);
    render(<DiagnosticsPanel />);
    expect(liveApi.compare).not.toHaveBeenCalled();
    await user.click(screen.getByText("多 DNS 对比"));
    expect(await screen.findByText(/解析地址存在差异/)).toBeInTheDocument();
    expect(screen.getByText(/AAAA 超时/)).toBeInTheDocument();
  });

  it("丢包不按零延迟计算，保留真实 0 ms", () => {
    const stats = quality([success(0), success(10), lost, success(20), success(30)]);
    expect(stats.loss).toBeCloseTo(20);
    expect(stats).toMatchObject({ avg: 15, p95: 30, jitter: 10 });
    expect(stats.advice).toContain("丢包");
    expect(quality([lost, lost])).toMatchObject({ avg: null, jitter: null, p95: null, loss: 100 });
  });

  it("停止后忽略旧事件，路由追踪显示跳数，退出时释放任务", async () => {
    const user = userEvent.setup();
    let reject!: (e: string) => void;
    vi.mocked(liveApi.run).mockImplementation(() => new Promise<void>((_, fail) => { reject = fail; }));
    const page = render(<DiagnosticsPanel />);
    await user.click(screen.getByText("持续 Ping"));
    const [, trace, id, emit] = vi.mocked(liveApi.run).mock.calls[0];
    expect(trace).toBe(false);
    act(() => emit(success(8)));
    expect(screen.getByText(/累计 1 次/)).toBeInTheDocument();
    await user.click(screen.getByText("停止 Ping"));
    expect(liveApi.stop).toHaveBeenCalledWith(id);
    await act(async () => reject("cancelled"));
    await user.click(screen.getByText("路由追踪"));
    const [, tracing, next, hop] = vi.mocked(liveApi.run).mock.calls[1];
    expect(tracing).toBe(true);
    act(() => { emit(success(100)); hop(lost); });
    expect(screen.queryByText("到达目标")).not.toBeInTheDocument();
    expect(screen.getByText("超时")).toBeInTheDocument();
    page.unmount();
    expect(liveApi.stop).toHaveBeenCalledWith(next);
  });
});
