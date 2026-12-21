import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { liveApi, networkCheckApi, speedTestApi, type ProbeEndpoint, type SpeedProgress, type TargetProbe, type TransferResult, type LatencyResult } from "@/features/toolbox/speed-test/speed-test-api";
import { ToolboxPage } from "./ToolboxPage";

const eventMock = vi.hoisted(() => ({
  handler: undefined as ((event: { payload: SpeedProgress }) => void) | undefined,
  handlers: new Map<string, (event: { payload: unknown }) => void>(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, handler: (event: { payload: unknown }) => void) => {
    eventMock.handlers.set(name, handler);
    if (name === "speed-test-progress") eventMock.handler = handler as typeof eventMock.handler;
    return () => {
      eventMock.handlers.delete(name);
      if (eventMock.handler === handler) eventMock.handler = undefined;
    };
  }),
}));
vi.mock("qrcode", () => ({
  default: {
    toDataURL: vi.fn(async () => "data:image/png;base64,AAAA"),
    toString: vi.fn(async () => "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>"),
  },
}));
vi.mock("../services/tauri", () => ({ isTauri: () => true }));
vi.mock("@/features/toolbox/speed-test/speed-test-api", () => ({
  liveApi: { adapters: vi.fn(async () => []), run: vi.fn(), stop: vi.fn(async () => undefined) },
  speedTestApi: { choose: vi.fn(), cancel: vi.fn(async () => undefined), latency: vi.fn(), download: vi.fn(), upload: vi.fn(), ipInfo: vi.fn(), openMap: vi.fn() },
  networkCheckApi: { probe: vi.fn(), cancel: vi.fn(async () => undefined), openTarget: vi.fn(async () => undefined) },
}));

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  eventMock.handler = undefined;
  eventMock.handlers.clear();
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

const probeOk = (latencyMs: number, status: number | null = null): ProbeEndpoint => ({
  reachable: true,
  latencyMs,
  status,
  message: null,
  skipped: false,
});

function makeRichProbe(overrides: Partial<TargetProbe> = {}): TargetProbe {
  const base = (): TargetProbe => {
    const httpOk = {
      ...probeOk(55.1, 200),
      finalUrl: "http://example.com:8080/path?q=1",
      redirects: [],
      server: "nginx",
      contentType: "text/html; charset=UTF-8",
      httpVersion: "HTTP/1.1",
      remoteIp: "93.184.216.34",
      title: "Example Domain",
      headers: [
        { name: "strict-transport-security", value: "max-age=31536000" },
        { name: "content-type", value: "text/html; charset=UTF-8" },
      ],
      timings: { dnsMs: 12.5, tcpMs: 18.5, tlsMs: null, ttfbMs: 40.2, totalMs: 45.6 },
      stats: { samples: 3, minMs: 38.1, avgMs: 40.2, maxMs: 42.5, jitterMs: 2.2 },
      tls: null,
    };
    const httpsOk = {
      ...probeOk(66.4, 200),
      finalUrl: "https://example.com:8080/path?q=1",
      redirects: [{ url: "https://example.com:8080/path?q=1", status: 301, location: "https://www.example.com:8080/path?q=1" }],
      server: "cloudflare",
      contentType: "text/html; charset=UTF-8",
      httpVersion: "HTTP/2",
      remoteIp: "93.184.216.34",
      title: "Example Domain",
      headers: [
        { name: "content-security-policy", value: "default-src 'self'" },
        { name: "x-frame-options", value: "DENY" },
      ],
      timings: { dnsMs: 12.5, tcpMs: 42.25, tlsMs: 31.5, ttfbMs: 60.1, totalMs: 66.4 },
      stats: { samples: 3, minMs: 64.1, avgMs: 66.4, maxMs: 69.2, jitterMs: 2.55 },
      tls: {
        subject: "CN=example.com",
        issuer: "CN=Test CA",
        validFrom: "2026-01-01 00:00:00 GMT",
        validTo: "2027-01-01 00:00:00 GMT",
        daysRemaining: 20,
        verifyOk: true,
        message: null,
        protocol: "TLS 1.3",
        cipher: "TLS_AES_256_GCM_SHA384",
        sans: ["example.com", "*.example.com"],
        sanMatch: true,
        chain: [
          { subject: "CN=example.com", issuer: "CN=Test CA", validTo: "2027-01-01 00:00:00 GMT" },
          { subject: "CN=Test CA", issuer: "CN=Root CA", validTo: "2035-01-01 00:00:00 GMT" },
        ],
        handshakeMs: 31.5,
        skipped: false,
      },
    };
    return {
      host: "example.com",
      path: "/path?q=1",
      probeIp: "93.184.216.34",
      dns: {
        resolved: true,
        addresses: ["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"],
        latencyMs: 12.5,
        message: null,
        server: "223.5.5.5",
        records: [
          { recordType: "A", name: "example.com", value: "93.184.216.34", ttl: 300 },
          { recordType: "CNAME", name: "example.com", value: "edge.example.com", ttl: 120 },
          { recordType: "MX", name: "example.com", value: "10 mail.example.com", ttl: 600 },
          { recordType: "TXT", name: "example.com", value: "v=spf1 -all", ttl: 60 },
        ],
        cnameChain: ["edge.example.com"],
        usedTypes: ["A", "AAAA", "CNAME", "MX", "TXT"],
        skipped: false,
      },
      icmp: {
        available: true,
        sent: 4,
        received: 4,
        packetLossPercent: 0,
        minMs: 12.1,
        avgMs: 15.2,
        maxMs: 20.3,
        message: null,
        jitterMs: 1.5,
        targetIp: "93.184.216.34",
        skipped: false,
      },
      ping: probeOk(18.5),
      tcp80: probeOk(18.5),
      tcp443: probeOk(42.25),
      http: httpOk,
      https: httpsOk,
      customPort: probeOk(25.3),
      customPortNumber: 8080,
      customPorts: [
        { port: 8080, endpoint: probeOk(25.3) },
        { port: 8443, endpoint: probeOk(26.4) },
      ],
      dualStack: {
        ipv4: {
          family: "IPv4",
          address: "93.184.216.34",
          tcp443: probeOk(40.1),
          tcp80: probeOk(18.5),
          tcpPort: probeOk(25.3),
          tcpPortNumber: 8080,
          https: probeOk(64.2, 200),
          http: probeOk(53.1, 200),
          icmp: {
            available: true,
            sent: 4,
            received: 4,
            packetLossPercent: 0,
            minMs: 12,
            avgMs: 15.2,
            maxMs: 20,
            message: null,
            jitterMs: 1.2,
            targetIp: "93.184.216.34",
            skipped: false,
          },
        },
        ipv6: {
          family: "IPv6",
          address: "2606:2800:220:1:248:1893:25c8:1946",
          tcp443: probeOk(48.1),
          tcp80: probeOk(22.3),
          tcpPort: probeOk(30.2),
          tcpPortNumber: 8080,
          https: probeOk(70.5, 200),
          http: probeOk(58.4, 200),
          icmp: null,
        },
      },
    };
  };
  return { ...base(), ...overrides };
}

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

  it("切换工具后保留地址生成器的选择", async () => {
    const user = userEvent.setup();
    render(<ToolboxPage />);
    await user.click(screen.getByRole("button", { name: "地址生成器" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "国家/地区" }), "JP");
    await user.click(screen.getByRole("button", { name: "二维码" }));
    expect(screen.queryByRole("combobox", { name: "国家/地区" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "地址生成器" }));
    expect(screen.getByRole("combobox", { name: "国家/地区" })).toHaveValue("JP");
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

  it("测当前出口锁定已识别的系统代理，展示实际下载出口且不写入地址", async () => {
    const user = userEvent.setup();
    const path = { viaProxy:true, label:"系统代理 · localhost:7897" };
    const exit = { ip:"203.0.113.12", family:"IPv4" as const, country:"US", region:null, city:"Los Angeles",
      isp:"AS1234", timezone:null, source:"Cloudflare", path };
    vi.mocked(speedTestApi.ipInfo).mockResolvedValueOnce(exit);
    vi.mocked(speedTestApi.latency).mockResolvedValueOnce({latencyMs:12, jitterMs:2, samples:20, path, exit});
    const transfer = {mbps:20,bytes:10000,elapsedMs:500,path};
    vi.mocked(speedTestApi.download).mockResolvedValueOnce({...transfer,exit:{...exit,ip:"203.0.113.15"}});
    vi.mocked(speedTestApi.upload).mockResolvedValueOnce(transfer);
    render(<ToolboxPage tool="speed" />);
    expect(await screen.findByText(path.label)).toBeInTheDocument();
    await user.click(screen.getByRole("button",{name:"测当前出口"}));
    expect(await screen.findByText("下载出口 203.0.113.15")).toBeInTheDocument();
    expect(screen.getByText(/测速期间检测到多个出口/)).toBeInTheDocument();
    expect(speedTestApi.latency).toHaveBeenCalledWith("overseas",expect.any(String),undefined,expect.objectContaining({mode:"proxy"}));
    for (const api of [speedTestApi.download,speedTestApi.upload]) {
      expect(api).toHaveBeenCalledWith("overseas",expect.any(String),false,undefined,expect.objectContaining({mode:"proxy"}));
    }
    const saved=localStorage.getItem("ybox.speed-test-reports")!;
    expect(JSON.parse(saved)[0].transport).toBe("proxy");
    expect(saved).not.toMatch(/203\.0\.113|localhost|7897/);
  });

  it("切换系统路由后旧代理查询不能覆盖 VPN 出口", async () => {
    const user = userEvent.setup();
    const info = { ip:"203.0.113.20",family:"IPv4" as const,country:"US",region:null,city:null,isp:null,timezone:null,
      source:"Cloudflare",path:{viaProxy:false,label:"系统路由 · tun0"} };
    let finish!: (value: typeof info)=>void;
    vi.mocked(speedTestApi.ipInfo).mockImplementationOnce(()=>new Promise(done=>{finish=done;})).mockResolvedValueOnce(info);
    render(<ToolboxPage tool="speed" />);
    await user.selectOptions(screen.getByLabelText("测速网络路径"),"system");
    expect(await screen.findByText(info.path.label)).toBeInTheDocument();
    expect(speedTestApi.ipInfo).toHaveBeenLastCalledWith("system",undefined,undefined);
    await act(async()=>finish({...info,ip:"203.0.113.33"}));
    expect(screen.getByText(info.ip)).toBeInTheDocument();
    expect(screen.queryByText("203.0.113.33")).not.toBeInTheDocument();
  });

  it("自动识别并展示公网 IP 信息且支持重新识别", async () => {
    const user = userEvent.setup();
    render(<ToolboxPage />);

    await user.click(screen.getByRole("button", { name: "网络测速" }));
    expect(await screen.findByText("14.119.122.133")).toBeInTheDocument();
    expect(screen.getByText("中国 广东 珠海")).toBeInTheDocument();
    expect(screen.getByText("电信")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "当前出口" })).getByText("IPv4")).toBeInTheDocument();
    expect(screen.getByText("来源：ipip.net")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "在地图中查看 中国 广东 珠海" }));
    await waitFor(() => expect(speedTestApi.openMap).toHaveBeenCalledWith("中国 广东 珠海"));

    await user.click(screen.getByRole("button", { name: "重新识别" }));
    await waitFor(() => expect(speedTestApi.ipInfo).toHaveBeenCalledTimes(2));
  });

  it("支持从本机检测目标域名或 IP 的端口、DNS、TLS 与重定向信息", async () => {
    const user = userEvent.setup();
    const ok = (latencyMs: number, status: number | null = null) => ({ reachable: true, latencyMs, status, message: null });
    const httpsOk = {
      ...ok(66.4, 200),
      finalUrl: "https://www.example.com/",
      redirects: [{ url: "https://example.com/", status: 301, location: "https://www.example.com/" }],
      server: "cloudflare",
      contentType: "text/html; charset=UTF-8",
      httpVersion: "HTTP/2",
      tls: {
        subject: "CN=www.example.com",
        issuer: "CN=Test CA",
        validFrom: "2026-01-01 00:00:00 GMT",
        validTo: "2027-01-01 00:00:00 GMT",
        daysRemaining: 20,
        verifyOk: true,
        message: null,
      },
    };
    const httpOk = {
      ...ok(55.1, 200),
      finalUrl: "http://example.com/",
      redirects: [],
      server: "cloudflare",
      contentType: "text/html",
      httpVersion: "HTTP/1.1",
      tls: null,
    };
    const baseProbe: TargetProbe = {
      host: "example.com",
      path: "/path",
      dns: { resolved: true, addresses: ["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"], latencyMs: 12.5, message: null },
      icmp: { available: true, sent: 4, received: 4, packetLossPercent: 0, minMs: 12.1, avgMs: 15.2, maxMs: 20.3, message: null },
      ping: ok(18.5),
      tcp80: ok(18.5),
      tcp443: ok(42.25),
      http: httpOk,
      https: httpsOk,
      customPort: ok(25.3),
      customPortNumber: 8080,
    };
    vi.mocked(networkCheckApi.probe).mockResolvedValueOnce(baseProbe);
    render(<ToolboxPage tool="speed" />);

    await user.type(screen.getByLabelText("检测目标"), "https://example.com/path");
    expect(screen.getByText("将检测路径 /path。")).toBeInTheDocument();
    await user.type(screen.getByLabelText("公网端口"), "8080");
    await user.click(screen.getByRole("button", { name: "开始检测" }));

    await waitFor(() => expect(networkCheckApi.probe).toHaveBeenCalledWith(
      "https://example.com/path",
      [8080],
      expect.objectContaining({ timeoutMs: 5000, method: "GET", ipFamily: "auto", samples: 3, checks: ["dns", "icmp", "tcp", "http", "tls"] }),
      expect.any(String),
    ));
    expect(await screen.findByText(/目标可达：路径 \/path，HTTPS 200/)).toBeInTheDocument();
    expect(screen.getByText("HTTP/2")).toBeInTheDocument();
    expect(screen.getByText("HTTP/1.1")).toBeInTheDocument();
    expect(screen.getAllByText("HTTPS :8080").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("HTTP :8080").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("example.com:8080/path").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("本机 Ping（TCP 握手）")).toBeInTheDocument();
    expect(screen.getByText("ICMP Ping")).toBeInTheDocument();
    expect(screen.getByText(/丢包 0%/)).toBeInTheDocument();
    expect(screen.getAllByText("42.25 ms").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("TCP 8080")).toBeInTheDocument();
    expect(screen.getByText("80 和 443")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "下载速度仪表" })).toBeInTheDocument();
    expect(screen.getByText("DNS 解析")).toBeInTheDocument();
    expect(screen.getByText(/93\.184\.216\.34/)).toBeInTheDocument();
    expect(screen.getByText("TLS 证书")).toBeInTheDocument();
    expect(screen.getByText("CN=Test CA")).toBeInTheDocument();
    expect(screen.getByText(/剩余 20 天/)).toBeInTheDocument();
    expect(screen.getByText(/重定向（1 次）/)).toBeInTheDocument();
    expect(screen.getAllByText(/Server: cloudflare/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/诊断建议：HTTPS 证书将在 20 天后过期/)).toBeInTheDocument();
    expect(screen.getByText(/首次检测该目标/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "复制结论" }));
    const copied = await navigator.clipboard.readText();
    expect(copied).toContain("YBox 网络检测 · example.com:8080/path");
    expect(copied).toContain("HTTPS：200（66.40 ms · HTTP/2）");
    expect(copied).toContain("HTTP：200（55.10 ms · HTTP/1.1）");
    expect(copied).toContain("DNS：93.184.216.34");
    expect(copied).toContain("TLS 颁发者：CN=Test CA");
    expect(copied).toContain("ICMP Ping：15.20 ms");
    expect(screen.getByRole("button", { name: "example.com:8080/path" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "加入网页监控" }));
    const monitors = JSON.parse(localStorage.getItem("ybox.ops.monitors") ?? "[]") as { url: string }[];
    expect(monitors[0].url).toBe("https://example.com:8080/path");
    expect(screen.getByRole("button", { name: "导出报告" })).toBeInTheDocument();

    vi.mocked(networkCheckApi.probe).mockResolvedValueOnce({
      ...baseProbe,
      ping: ok(28.5),
      https: { ...httpsOk, latencyMs: 80 },
    });
    await user.click(screen.getByRole("button", { name: "开始检测" }));
    expect(await screen.findByText(/Ping 18\.50 ms → 28\.50 ms（\+10\.00 ms）/)).toBeInTheDocument();

    vi.mocked(networkCheckApi.probe).mockResolvedValueOnce(baseProbe);
    await user.click(screen.getByRole("button", { name: "example.com:8080/path" }));
    await waitFor(() => expect(networkCheckApi.probe).toHaveBeenLastCalledWith(
      "example.com:8080/path",
      [8080],
      expect.objectContaining({ timeoutMs: 5000, method: "GET", ipFamily: "auto" }),
      expect.any(String),
    ));
  });

  it("常用目标可一键发起检测并自动记录最近检测", async () => {
    const user = userEvent.setup();
    const ok = (latencyMs: number, status: number | null = null) => ({ reachable: true, latencyMs, status, message: null });
    const httpOk = {
      ...ok(50, 200),
      finalUrl: "http://github.com/",
      redirects: [],
      server: "GitHub.com",
      contentType: "text/html",
      httpVersion: "HTTP/1.1",
      tls: null,
    };
    const httpsOk = {
      ...ok(52, 200),
      finalUrl: "https://github.com/",
      redirects: [],
      server: "GitHub.com",
      contentType: "text/html",
      httpVersion: "HTTP/2",
      tls: null,
    };
    vi.mocked(networkCheckApi.probe).mockResolvedValue({
      host: "github.com",
      path: "/",
      dns: { resolved: true, addresses: ["140.82.112.4"], latencyMs: 8, message: null },
      icmp: { available: true, sent: 4, received: 4, packetLossPercent: 0, minMs: 25, avgMs: 30, maxMs: 35, message: null },
      ping: ok(30),
      tcp80: ok(30),
      tcp443: ok(32),
      http: httpOk,
      https: httpsOk,
      customPort: null,
      customPortNumber: null,
    } satisfies TargetProbe);
    render(<ToolboxPage tool="speed" />);

    await user.click(screen.getByRole("button", { name: "github.com" }));
    await waitFor(() => expect(networkCheckApi.probe).toHaveBeenCalledWith(
      "github.com",
      undefined,
      expect.objectContaining({ timeoutMs: 5000, method: "GET", ipFamily: "auto" }),
      expect.any(String),
    ));
    expect(await screen.findByText(/目标可达：HTTPS 200/)).toBeInTheDocument();
    expect(screen.getByLabelText("检测目标")).toHaveValue("github.com");
    expect(screen.getByText("最近检测")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "github.com" })).toHaveLength(2);

    await user.click(screen.getByRole("button", { name: "固定 github.com" }));
    expect(screen.getByText("固定目标")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "取消固定 github.com" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "取消固定 github.com" }));
    expect(screen.queryByText("固定目标")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "固定 github.com" }));
    await user.click(screen.getByRole("button", { name: "清空固定" }));
    expect(screen.queryByText("固定目标")).not.toBeInTheDocument();
    expect(screen.queryByText("最近检测")).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "github.com" })).toHaveLength(1);
  });

  it("网络检测校验空目标与端口范围并展示检测失败", async () => {
    const user = userEvent.setup();
    render(<ToolboxPage tool="speed" />);

    await user.click(screen.getByRole("button", { name: "开始检测" }));
    expect(screen.getByRole("alert")).toHaveTextContent("请输入域名或 IP 地址");

    await user.type(screen.getByLabelText("检测目标"), "example.com");
    await user.type(screen.getByLabelText("公网端口"), "70000");
    await user.click(screen.getByRole("button", { name: "开始检测" }));
    expect(screen.getByRole("alert")).toHaveTextContent("公网端口应为 1–65535 之间的整数");
    expect(networkCheckApi.probe).not.toHaveBeenCalled();

    vi.mocked(networkCheckApi.probe).mockRejectedValue(new Error("目标无效"));
    await user.clear(screen.getByLabelText("公网端口"));
    await user.click(screen.getByRole("button", { name: "开始检测" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("目标无效"));
  });

  it("支持配置超时、HTTP 方法与 IP 协议并可取消检测", async () => {
    const user = userEvent.setup();
    vi.mocked(networkCheckApi.probe).mockImplementationOnce(() => new Promise<TargetProbe>(() => undefined));
    render(<ToolboxPage tool="speed" />);

    await user.type(screen.getByLabelText("检测目标"), "example.com");
    await user.selectOptions(screen.getByLabelText("检测超时"), "10000");
    await user.selectOptions(screen.getByLabelText("HTTP 方法"), "HEAD");
    await user.selectOptions(screen.getByLabelText("IP 协议"), "ipv4");
    await user.click(screen.getByRole("button", { name: "开始检测" }));

    await waitFor(() => expect(networkCheckApi.probe).toHaveBeenCalledWith(
      "example.com",
      undefined,
      expect.objectContaining({ timeoutMs: 10000, method: "HEAD", ipFamily: "ipv4" }),
      expect.any(String),
    ));
    await user.click(screen.getByRole("button", { name: "取消检测" }));
    expect(networkCheckApi.cancel).toHaveBeenCalledWith(vi.mocked(networkCheckApi.probe).mock.calls[0][3]);
    expect(screen.getByText("已取消检测")).toBeInTheDocument();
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

  it("不再展示或轮询网卡面板，保留出口测速及历史筛选", async () => {
    const user = userEvent.setup();
    vi.mocked(speedTestApi.latency).mockResolvedValue({ latencyMs: 22, jitterMs: 2, samples: 20 });
    vi.mocked(speedTestApi.download).mockResolvedValue({ mbps: 30, bytes: 2000000, elapsedMs: 550 });
    vi.mocked(speedTestApi.upload).mockResolvedValue({ mbps: 8, bytes: 1000000, elapsedMs: 1000 });
    render(<ToolboxPage tool="speed" />);
    expect(screen.queryByRole("region", { name: "网卡与实时流量" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "跳到网卡与实时流量" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("测速网络路径")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "开始测速" }));
    await screen.findByText("测速完成");
    expect(liveApi.adapters).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "抖动趋势" }));
    expect(screen.getByRole("img", { name: "抖动趋势图" })).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("筛选测速历史"), "overseas");
    expect(screen.getByText("当前筛选没有记录")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "导出 CSV" })).toBeDisabled();
  });

  it("自动选线后同节点三轮独立测速，按各指标中位数保存单条记录", async () => {
    const user = userEvent.setup();
    vi.mocked(speedTestApi.choose).mockResolvedValueOnce("shenzhen");
    for (const [latencyMs, down, up] of [[25, 99, 2],[40, 5, 10],[10, 60, 30]]) {
      const base = {latencyMs, jitterMs:2, samples:20};
      vi.mocked(speedTestApi.latency).mockResolvedValueOnce(base);
      const sample = {bytes:100, elapsedMs: 1000, loaded: {...base,latencyMs:latencyMs+105}};
      vi.mocked(speedTestApi.download).mockResolvedValueOnce({...sample,mbps:down});
      vi.mocked(speedTestApi.upload).mockResolvedValueOnce({...sample,mbps:up});
    }
    render(<ToolboxPage tool="speed" />);
    await user.selectOptions(screen.getByLabelText("测速节点"),"auto");
    await user.selectOptions(screen.getByLabelText("测速协议"),"v4");
    await user.selectOptions(screen.getByLabelText("并发连接"),"2");
    await user.selectOptions(screen.getByLabelText("测速次数"),"3");
    expect(screen.getByText("168 MiB")).toBeInTheDocument();
    await user.type(screen.getByLabelText("签约下行"),"100");
    await user.click(screen.getByRole("button",{name:"开始测速"}));
    await screen.findByText("测速完成");
    expect(speedTestApi.choose).toHaveBeenCalledTimes(1);
    const calls=vi.mocked(speedTestApi.download).mock.calls;
    expect(new Set(calls.map(call=>call[1])).size).toBe(3);
    expect(calls.every(([node,,,source,opt])=>node==="shenzhen" && !source && opt?.streams===2 && opt.ipv6===false)).toBe(true);
    expect(screen.getByText("60.0%")).toBeInTheDocument();
    expect(screen.getByText(/严重拥塞/)).toBeInTheDocument();
    const saved=JSON.parse(localStorage.getItem("ybox.speed-test-reports")!);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({node:"shenzhen",rounds:3,downloadMbps:60,uploadMbps:10,latencyMs:25,downloadLoaded:130,downloadBytes:300});
  });

  it("取消三轮测试后不启动下一阶段，不写历史", async () => {
    const user = userEvent.setup();
    let resolve!: (value:LatencyResult)=>void;
    vi.mocked(speedTestApi.latency).mockImplementationOnce(()=>new Promise(done=>{resolve=done;}));
    render(<ToolboxPage tool="speed" />);
    await user.selectOptions(screen.getByLabelText("测速次数"),"3");
    await user.click(screen.getByRole("button",{name:"开始测速"}));
    await user.click(screen.getByRole("button",{name:"取消测速"}));
    await act(async()=>resolve({latencyMs:20,jitterMs:1,samples:20}));
    expect(speedTestApi.latency).toHaveBeenCalledTimes(1);
    expect(speedTestApi.download).not.toHaveBeenCalled();
    expect(localStorage.getItem("ybox.speed-test-reports")).toBeNull();
  });

  it("自定义 HTTPS 线路仅向测速接口传递地址，历史时间筛选排除旧结果", async () => {
    const user = userEvent.setup();
    localStorage.setItem("ybox.speed-test-reports", JSON.stringify([{
      id:"old",finishedAt:Date.now()-8*86400000,node:"domestic",lite:false,downloadMbps:11,uploadMbps:3,latencyMs:5,jitterMs:1,
    }]));
    vi.mocked(speedTestApi.latency).mockResolvedValueOnce({latencyMs:8,jitterMs:1,samples:20});
    vi.mocked(speedTestApi.download).mockResolvedValueOnce({mbps:90,bytes:3000,elapsedMs:10});
    vi.mocked(speedTestApi.upload).mockResolvedValueOnce({mbps:30,bytes:2000,elapsedMs:12});
    render(<ToolboxPage tool="speed" />);
    await user.selectOptions(screen.getByLabelText("测速节点"),"custom");
    await user.selectOptions(screen.getByLabelText("测速协议"),"v6");
    const urls = ["https://example.org/p","https://example.org/d","https://example.org/u"];
    for (const [i,label] of ["延迟地址","下载地址","上传地址"].entries()) {
      await user.click(screen.getByLabelText(label));
      await user.paste(urls[i]);
    }
    await user.click(screen.getByRole("button",{name:"开始测速"}));
    expect(await screen.findByText(/负载样本不足/)).toBeInTheDocument();
    expect(speedTestApi.upload).toHaveBeenCalledWith("custom",expect.any(String),false,undefined,expect.objectContaining({custom:urls,ipv6:true}));
    expect(localStorage.getItem("ybox.speed-test-reports")).not.toContain("example.org");
    expect(screen.getByText("下载 11.00 Mbps")).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("测速历史时间范围"),"7");
    expect(screen.queryByText("下载 11.00 Mbps")).not.toBeInTheDocument();
    expect(screen.getByText("下载 90.00 Mbps")).toBeInTheDocument();
  });

  it("保存测速历史并展示趋势、支持切换指标与清空确认", async () => {
    const user = userEvent.setup();
    vi.mocked(speedTestApi.latency).mockResolvedValue({ latencyMs: 20, jitterMs: 1.5, samples: 5 });
    vi.mocked(speedTestApi.download).mockResolvedValue({ mbps: 60, bytes: 4_194_304, elapsedMs: 500 });
    vi.mocked(speedTestApi.upload).mockResolvedValue({ mbps: 12, bytes: 2_097_152, elapsedMs: 600 });
    render(<ToolboxPage tool="speed" />);

    await user.click(screen.getByRole("button", { name: "开始测速" }));
    expect(await screen.findByText("测速完成")).toBeInTheDocument();
    expect(screen.getByText("测速历史")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "下载趋势图" })).toBeInTheDocument();
    expect(screen.getByText("下载 60.00 Mbps")).toBeInTheDocument();
    expect(screen.getByText("平均下载")).toBeInTheDocument();
    expect(localStorage.getItem("ybox.speed-test-reports")).toContain("60");
    expect(screen.getByRole("button", { name: "导出 JSON" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "导出 CSV" })).toBeEnabled();

    await user.click(screen.getByRole("button", { name: "上传趋势" }));
    expect(screen.getByRole("img", { name: "上传趋势图" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "清空历史" }));
    expect(screen.getByText("确认清空？")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "确认" }));
    expect(screen.getByText(/暂无测速历史/)).toBeInTheDocument();
    expect(localStorage.getItem("ybox.speed-test-reports")).toBe("[]");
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

  it("支持折叠与展开分区并提供顶部快速跳转", async () => {
    const user = userEvent.setup();
    render(<ToolboxPage tool="speed" />);
    expect(await screen.findByText("14.119.122.133")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "折叠当前出口" }));
    expect(screen.queryByText("来源：ipip.net")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "展开当前出口" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "折叠网络检测" }));
    expect(screen.queryByLabelText("检测目标")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "跳到网络检测" })).toBeInTheDocument();
  });

  it("下载失败后可仅重试下载并继续上传", async () => {
    const user = userEvent.setup();
    vi.mocked(speedTestApi.latency).mockResolvedValue({ latencyMs: 11, jitterMs: 0.8, samples: 5 });
    vi.mocked(speedTestApi.download).mockRejectedValueOnce(new Error("请求超时"))
      .mockResolvedValue({ mbps: 70, bytes: 4_194_304, elapsedMs: 450 });
    vi.mocked(speedTestApi.upload).mockResolvedValue({ mbps: 10, bytes: 2_097_152, elapsedMs: 500 });
    render(<ToolboxPage tool="speed" />);

    await user.click(screen.getByRole("button", { name: "开始测速" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("下载测试失败");
    await user.click(screen.getByRole("button", { name: "仅重试下载" }));
    expect(await screen.findByText("测速完成")).toBeInTheDocument();
    expect(speedTestApi.latency).toHaveBeenCalledTimes(1);
    expect(speedTestApi.download).toHaveBeenCalledTimes(2);
    expect(speedTestApi.upload).toHaveBeenCalledTimes(1);
    expect(screen.getAllByText("70.00").length).toBeGreaterThanOrEqual(1);
  });

  it("上传失败后仅重试上传并保留延迟与下载结果", async () => {
    const user = userEvent.setup();
    vi.mocked(speedTestApi.latency).mockResolvedValue({ latencyMs: 12, jitterMs: 1, samples: 5 });
    vi.mocked(speedTestApi.download).mockResolvedValue({ mbps: 80, bytes: 4_194_304, elapsedMs: 400 });
    vi.mocked(speedTestApi.upload).mockRejectedValueOnce(new Error("请求超时")).mockResolvedValue({ mbps: 9, bytes: 524_288, elapsedMs: 500 });
    render(<ToolboxPage tool="speed" />);

    await user.click(screen.getByRole("button", { name: "开始测速" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("上传测试失败");
    expect(screen.getAllByText("80.00").length).toBeGreaterThanOrEqual(1);
    await user.click(screen.getByRole("button", { name: "仅重试上传" }));
    expect(await screen.findByText("测速完成")).toBeInTheDocument();
    expect(speedTestApi.latency).toHaveBeenCalledTimes(1);
    expect(speedTestApi.download).toHaveBeenCalledTimes(1);
    expect(speedTestApi.upload).toHaveBeenCalledTimes(2);
    expect(screen.getAllByText("9.00").length).toBeGreaterThanOrEqual(1);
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
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "10");
    expect(screen.getByText(/采样 2 \/ 20 · 10%/)).toBeInTheDocument();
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

  it("展示 DNS 记录、HTTP 阶段耗时与响应头、TLS 扩展信息与双栈对比", async () => {
    const user = userEvent.setup();
    vi.mocked(networkCheckApi.probe).mockResolvedValue(makeRichProbe());
    render(<ToolboxPage tool="speed" />);

    await user.type(screen.getByLabelText("检测目标"), "example.com");
    await user.type(screen.getByLabelText("公网端口"), "8080, 8443");
    await user.click(screen.getByRole("button", { name: "开始检测" }));

    expect(await screen.findByText(/目标可达：/)).toBeInTheDocument();
    expect(screen.getByText(/服务器：223\.5\.5\.5/)).toBeInTheDocument();
    expect(screen.getByText(/实际探测 IP：93\.184\.216\.34/)).toBeInTheDocument();
    expect(screen.getByText(/CNAME 链：edge\.example\.com/)).toBeInTheDocument();
    expect(screen.getByText("v=spf1 -all")).toBeInTheDocument();
    expect(screen.getAllByText("TTL 300s").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/标题：Example Domain/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/分阶段：DNS 12\.50 ms · TCP 18\.50 ms/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/采样 3 次/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/响应头（2）/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("TLS 1.3")).toBeInTheDocument();
    expect(screen.getByText("TLS_AES_256_GCM_SHA384")).toBeInTheDocument();
    expect(screen.getByText("匹配")).toBeInTheDocument();
    expect(screen.getByText(/证书链（2）/)).toBeInTheDocument();
    expect(screen.getByText(/抖动 1\.50 ms/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "双栈对比" })).toBeInTheDocument();
    expect(screen.getAllByText("2606:2800:220:1:248:1893:25c8:1946").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("TCP 8443")).toBeInTheDocument();
    expect(screen.getAllByText(/example\.com:8080, 8443\/path\?q=1/).length).toBeGreaterThanOrEqual(1);

    const history = screen.getByRole("region", { name: "检测历史" });
    expect(within(history).getByRole("img", { name: "Ping检测趋势图" })).toBeInTheDocument();
    expect(within(history).getByRole("button", { name: /^查看 / })).toBeInTheDocument();
    expect(localStorage.getItem("ybox.network-check-history")).toContain("Example Domain");
  });

  it("支持自定义 DNS 服务器、记录类型、采样次数、多端口、Host 头、SNI 与检测项", async () => {
    const user = userEvent.setup();
    vi.mocked(networkCheckApi.probe).mockResolvedValue(makeRichProbe());
    render(<ToolboxPage tool="speed" />);

    await user.type(screen.getByLabelText("检测目标"), "example.com");
    await user.type(screen.getByLabelText("公网端口"), "8080, 8443");
    await user.selectOptions(screen.getByLabelText("DNS 服务器"), "223.5.5.5");
    await user.selectOptions(screen.getByLabelText("记录类型"), "MX");
    await user.selectOptions(screen.getByLabelText("采样次数"), "5");
    await user.click(screen.getByRole("button", { name: "展开高级选项" }));
    await user.type(screen.getByLabelText("Host 头"), "example.test");
    await user.type(screen.getByLabelText("SNI"), "sni.example.com");
    await user.type(screen.getByLabelText("自定义 DNS 服务器"), "9.9.9.9:53");
    await user.click(screen.getByRole("checkbox", { name: "检测项 ICMP" }));
    await user.click(screen.getByRole("checkbox", { name: "检测项 TLS" }));
    await user.click(screen.getByRole("button", { name: "开始检测" }));

    await waitFor(() => expect(networkCheckApi.probe).toHaveBeenCalledWith(
      "example.com",
      [8080, 8443],
      expect.objectContaining({
        dnsServer: "9.9.9.9:53",
        recordTypes: ["MX"],
        samples: 5,
        checks: ["dns", "tcp", "http"],
        hostHeader: "example.test",
        sni: "sni.example.com",
      }),
      expect.any(String),
    ));
    expect(await screen.findByText("TCP 8080")).toBeInTheDocument();
    expect(screen.getByText("TCP 8443")).toBeInTheDocument();
    expect(screen.getAllByText(/example\.com:8080, 8443\/path\?q=1/).length).toBeGreaterThanOrEqual(1);
  });

  it("重新打开页面后，历史重测恢复协议、端口与高级选项", async () => {
    const user = userEvent.setup();
    const api = vi.mocked(networkCheckApi.probe);
    api.mockResolvedValue(makeRichProbe({ scheme: "https", path: "/status" }));
    const page = render(<ToolboxPage tool="speed" />);
    await user.type(screen.getByLabelText("检测目标"), "https://example.com/status");
    await user.type(screen.getByLabelText("公网端口"), "8080, 8443");
    await user.selectOptions(screen.getByLabelText("采样次数"), "5");
    await user.click(screen.getByRole("button", { name: "展开高级选项" }));
    await user.type(screen.getByLabelText("自定义 DNS 服务器"), "9.9.9.9:53");
    await user.type(screen.getByLabelText("SNI"), "sni.example.com");
    await user.click(screen.getByRole("checkbox", { name: "检测项 ICMP" }));
    await user.click(screen.getByRole("button", { name: "开始检测" }));
    await screen.findByRole("button", { name: /^重测 / });
    const [host, ports, options, firstId] = api.mock.calls[0];
    page.unmount();

    render(<ToolboxPage tool="speed" />);
    await user.click(screen.getByRole("button", { name: /^重测 / }));
    await waitFor(() => expect(api).toHaveBeenCalledTimes(2));
    expect(api.mock.calls[1]).toEqual([host, ports, options, expect.any(String)]);
    expect(api.mock.calls[1][3]).not.toBe(firstId);
    expect(screen.getByLabelText("采样次数")).toHaveValue("5");
    await user.click(screen.getByRole("button", { name: "展开高级选项" }));
    expect(screen.getByLabelText("自定义 DNS 服务器")).toHaveValue("9.9.9.9:53");
    expect(screen.getByLabelText("SNI")).toHaveValue("sni.example.com");
    expect(screen.getByRole("checkbox", { name: "检测项 ICMP" })).not.toBeChecked();
  });

  it("展示检测阶段进度，失败时保留上次结果，失败与取消的目标进入最近记录", async () => {
    const user = userEvent.setup();
    vi.mocked(networkCheckApi.probe).mockResolvedValueOnce(makeRichProbe());
    render(<ToolboxPage tool="speed" />);

    await user.type(screen.getByLabelText("检测目标"), "example.com");
    await user.click(screen.getByRole("button", { name: "开始检测" }));
    expect(await screen.findByText(/目标可达：/)).toBeInTheDocument();

    let rejectProbe: (reason?: unknown) => void = () => undefined;
    vi.mocked(networkCheckApi.probe).mockImplementationOnce(
      () => new Promise<TargetProbe>((_resolve, reject) => { rejectProbe = reject; }),
    );
    await user.clear(screen.getByLabelText("检测目标"));
    await user.type(screen.getByLabelText("检测目标"), "fail.example.com");
    await user.click(screen.getByRole("button", { name: "开始检测" }));
    await waitFor(() => expect(eventMock.handlers.has("network-probe-progress")).toBe(true));
    const progress = screen.getByRole("list", { name: "检测进度" });
    expect(within(progress).getByText("DNS")).toBeInTheDocument();
    const runId = vi.mocked(networkCheckApi.probe).mock.calls.at(-1)?.[3] as string;
    act(() => eventMock.handlers.get("network-probe-progress")?.({
      payload: { runId, stage: "dns", status: "done", ok: true, message: null, elapsedMs: 10 },
    }));
    expect(within(progress).getByText("DNS").className).toContain("text-success");
    act(() => rejectProbe(new Error("目标无效")));
    expect(await screen.findByRole("alert")).toHaveTextContent("目标无效");
    expect(screen.getByText("本次检测失败，下方保留上一次检测结果。")).toBeInTheDocument();
    expect(screen.getByText("本机 Ping（TCP 握手）")).toBeInTheDocument();
    expect(screen.getAllByText(/标题：Example Domain/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole("button", { name: "fail.example.com" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "删除 fail.example.com" }));
    expect(screen.queryByRole("button", { name: "fail.example.com" })).not.toBeInTheDocument();

    vi.mocked(networkCheckApi.probe).mockImplementationOnce(() => new Promise<TargetProbe>(() => undefined));
    await user.clear(screen.getByLabelText("检测目标"));
    await user.type(screen.getByLabelText("检测目标"), "cancel.example.com");
    await user.click(screen.getByRole("button", { name: "开始检测" }));
    await user.click(screen.getByRole("button", { name: "取消检测" }));
    expect(screen.getByText("已取消检测")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "cancel.example.com" })).toBeInTheDocument();
    vi.mocked(networkCheckApi.probe).mockResolvedValueOnce(makeRichProbe());
    await user.click(screen.getByRole("button", { name: "重新检测" }));
    await waitFor(() => expect(vi.mocked(networkCheckApi.probe).mock.calls.at(-1)?.[0]).toBe("example.com"));
  });

  it("检测历史可查看、重测、删除与清空，支持导出 JSON/Markdown 与快捷操作", async () => {
    const user = userEvent.setup();
    vi.mocked(networkCheckApi.probe).mockResolvedValue(makeRichProbe());
    render(<ToolboxPage tool="speed" />);

    await user.type(screen.getByLabelText("检测目标"), "example.com");
    await user.type(screen.getByLabelText("公网端口"), "8080, 8443");
    await user.click(screen.getByRole("button", { name: "开始检测" }));
    expect(await screen.findByText(/目标可达：/)).toBeInTheDocument();

    const history = screen.getByRole("region", { name: "检测历史" });
    expect(within(history).getByText(/HTTPS 200/)).toBeInTheDocument();
    await user.click(within(history).getByRole("button", { name: /^查看 / }));
    expect(screen.getByLabelText("检测目标")).toHaveValue("example.com/path");
    expect(screen.getByText(/已加载历史检测结果，查询参数未保存/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "复制 cURL" }));
    const curl = await navigator.clipboard.readText();
    expect(curl).toContain("curl -i -X GET");
    expect(curl).toContain("https://example.com:8080/path");
    expect(curl).not.toContain("?q=1");

    await user.click(screen.getByRole("button", { name: "打开目标" }));
    await waitFor(() => expect(networkCheckApi.openTarget).toHaveBeenCalledWith("https://example.com:8080/path"));

    await user.click(screen.getByRole("button", { name: "重新检测" }));
    await waitFor(() => expect(networkCheckApi.probe).toHaveBeenCalledTimes(2));
    expect(vi.mocked(networkCheckApi.probe).mock.calls[1][0]).toBe("example.com/path");
    expect(vi.mocked(networkCheckApi.probe).mock.calls[1][1]).toEqual([8080, 8443]);

    const downloaded: string[] = [];
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      downloaded.push(this.download);
    });
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => "blob:test");
    URL.revokeObjectURL = vi.fn();
    try {
      await user.click(screen.getByRole("button", { name: "导出报告" }));
      expect(downloaded.at(-1)).toMatch(/^ybox-network-check-example\.com-8080_8443-path-.*\.json$/);
      await user.click(screen.getByRole("button", { name: "导出 Markdown" }));
      expect(downloaded.at(-1)).toMatch(/^ybox-network-check-example\.com-8080_8443-path-.*\.md$/);
    } finally {
      clickSpy.mockRestore();
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
    }

    await user.click(within(history).getAllByRole("button", { name: /删除 .* 的检测记录/ })[0]);
    expect(within(history).getByRole("button", { name: /^查看 / })).toBeInTheDocument();
    await user.click(within(history).getByRole("button", { name: "清空检测历史" }));
    await user.click(within(history).getByRole("button", { name: "确认" }));
    expect(within(history).getByText(/暂无检测历史/)).toBeInTheDocument();
  });

  it("内网目标不自动留存，主动加入网页监控时允许内网地址", async () => {
    const user = userEvent.setup();
    const privateProbe = makeRichProbe({
      host: "192.168.1.10",
      path: "/",
      probeIp: "192.168.1.10",
      customPort: null,
      customPortNumber: null,
      customPorts: [],
      dualStack: null,
    });
    vi.mocked(networkCheckApi.probe).mockResolvedValue(privateProbe);
    render(<ToolboxPage tool="speed" />);

    await user.type(screen.getByLabelText("检测目标"), "192.168.1.10");
    await user.click(screen.getByRole("button", { name: "开始检测" }));
    expect(await screen.findByText(/目标可达：/)).toBeInTheDocument();
    for (const key of ["ybox.network-check-recent", "ybox.network-check-last", "ybox.network-check-history"]) {
      expect(localStorage.getItem(key) ?? "").not.toContain("192.168.1.10");
    }
    await user.click(screen.getByRole("button", { name: "加入网页监控" }));
    const monitors = JSON.parse(localStorage.getItem("ybox.ops.monitors") ?? "[]") as { url: string; allowPrivate: boolean }[];
    expect(monitors[0]).toMatchObject({ url: "https://192.168.1.10/", allowPrivate: true });

    expect(screen.queryByRole("button", { name: "固定 192.168.1.10" })).not.toBeInTheDocument();
  });

  it("跳过部分检测项时展示已跳过状态且不误报不可达", async () => {
    const user = userEvent.setup();
    const base = makeRichProbe();
    const skippedProbe: TargetProbe = {
      ...base,
      host: "skip.example.com",
      probeIp: null,
      dns: {
        resolved: false,
        addresses: [],
        latencyMs: null,
        message: "已跳过 DNS 检测",
        server: null,
        records: [],
        cnameChain: [],
        usedTypes: [],
        skipped: true,
      },
      icmp: {
        available: false,
        sent: 0,
        received: 0,
        packetLossPercent: null,
        minMs: null,
        avgMs: null,
        maxMs: null,
        message: "已跳过 ICMP 检测",
        jitterMs: null,
        targetIp: null,
        skipped: true,
      },
      ping: { reachable: false, latencyMs: null, status: null, message: "已跳过", skipped: true },
      tcp80: { reachable: false, latencyMs: null, status: null, message: "已跳过", skipped: true },
      tcp443: { reachable: false, latencyMs: null, status: null, message: "已跳过", skipped: true },
      https: { ...base.https, tls: { ...base.https.tls!, skipped: true, message: "已跳过 TLS 证书检测" } },
      customPort: null,
      customPortNumber: null,
      customPorts: [],
      dualStack: null,
    };
    vi.mocked(networkCheckApi.probe).mockResolvedValue(skippedProbe);
    render(<ToolboxPage tool="speed" />);

    await user.type(screen.getByLabelText("检测目标"), "skip.example.com");
    await user.click(screen.getByRole("button", { name: "开始检测" }));
    expect(await screen.findByText(/目标可达：/)).toBeInTheDocument();
    expect(screen.getByText("已跳过 DNS 检测")).toBeInTheDocument();
    expect(screen.getByText("已跳过 ICMP 检测")).toBeInTheDocument();
    expect(screen.getByText("已跳过 TLS 证书检测")).toBeInTheDocument();
  });
});
