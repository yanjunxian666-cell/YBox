import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Copy,
  Globe,
  Gauge,
  LoaderCircle,
  Map,
  MapPin,
  MonitorSmartphone,
  Network,
  RefreshCw,
  Square,
  Timer,
  Wifi,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { isTauri } from "../../services/tauri";
import { cn, formatBytes } from "../../lib/utils";
import { Button } from "../ui/Button";
import { SpeedChart } from "./SpeedChart";
import { niceSpeedScale, SpeedGauge } from "./SpeedGauge";
import { speedTestApi, type IpInfo, type SpeedProgress, type SpeedTestNode } from "./speed-test-api";

interface SpeedTestSnapshot {
  node: SpeedTestNode;
  latencyMs?: number;
  jitterMs?: number;
  downloadMbps?: number;
  downloadBytes?: number;
  uploadMbps?: number;
  uploadBytes?: number;
  smallSample?: boolean;
  notes: string[];
}

type SpeedTestStage = "latency" | "download" | "upload";
type GaugeMetric = "download" | "upload";

const stageNotes: Record<SpeedTestStage, string> = {
  latency: "正在测试 HTTP 延迟…",
  download: "正在测试下载速度…",
  upload: "正在测试上传速度…",
};

const nodeOptions: { value: SpeedTestNode; label: string; description: string; icon: LucideIcon }[] = [
  { value: "domestic", label: "国内节点", description: "腾讯云镜像 · 延迟 / 下载", icon: MonitorSmartphone },
  { value: "overseas", label: "国外节点", description: "jsDelivr / Cloudflare · 延迟 / 下载 / 上传", icon: Globe },
];

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function formatMetric(value: number | undefined, digits: number) {
  if (value === undefined) return "—";
  return value.toLocaleString("zh-CN", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function MetricCard({
  label,
  value,
  unit,
  detail,
  pending,
  icon: Icon,
}: {
  label: string;
  value: number | undefined;
  unit: string;
  detail?: string;
  pending?: boolean;
  icon: LucideIcon;
}) {
  const display = pending ? "…" : formatMetric(value, unit === "ms" ? 1 : 2);
  const detailText = pending ? "测试中…" : detail ?? "";
  return (
    <div className="rounded-xl border border-border bg-panel-subtle p-4">
      <div className="flex items-center gap-2 text-[11px] font-medium text-muted-foreground">
        <Icon className="size-3.5" />{label}
      </div>
      <p className="mt-2 flex items-baseline gap-1.5">
        <span className="text-xl font-semibold tabular-nums">{display}</span>
        <span className="text-[11px] text-muted-foreground">{unit}</span>
      </p>
      <p className="mt-1 min-h-4 truncate text-[11px] text-muted-foreground" title={detailText}>{detailText}</p>
    </div>
  );
}

export interface SpeedTestCommand {
  id: number;
  action: "start" | "cancel" | "select";
  node?: SpeedTestNode;
}

export function SpeedTestTool({ command }: { command?: SpeedTestCommand } = {}) {
  const native = isTauri();
  const [node, setNode] = useState<SpeedTestNode>("domestic");
  const [stage, setStage] = useState<SpeedTestStage | null>(null);
  const [result, setResult] = useState<SpeedTestSnapshot | null>(null);
  const [error, setError] = useState("");
  const [gaugeView, setGaugeView] = useState<GaugeMetric>("download");
  const [samples, setSamples] = useState<{ download: number[]; upload: number[] }>({ download: [], upload: [] });
  const [liveMbps, setLiveMbps] = useState<number | undefined>(undefined);
  const [ipInfo, setIpInfo] = useState<IpInfo | null>(null);
  const [ipLoading, setIpLoading] = useState(native);
  const [ipError, setIpError] = useState("");
  const activeRun = useRef<string | null>(null);
  const phase = useRef<SpeedTestStage | null>(null);
  const [liveBytes, setLiveBytes] = useState(0);

  function cancelRun() {
    const id = activeRun.current;
    activeRun.current = null;
    phase.current = null;
    if (id) void speedTestApi.cancel(id).catch(() => undefined);
  }
  const ipRequestId = useRef(0);
  const running = stage !== null;

  useEffect(() => () => {
    cancelRun();
    ipRequestId.current += 1;
  }, []);

  useEffect(() => {
    if (!command) return;
    if (command.action === "cancel") {
      stop();
      return;
    }
    if (command.action === "select") {
      if (command.node) selectNode(command.node);
      return;
    }
    void start(command.node);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [command?.id]);

  async function loadIpInfo() {
    if (!native) return;
    const request = ++ipRequestId.current;
    setIpLoading(true);
    setIpError("");
    try {
      const info = await speedTestApi.ipInfo();
      if (request === ipRequestId.current) setIpInfo(info);
    } catch (reason) {
      if (request === ipRequestId.current) {
        setIpInfo(null);
        setIpError(errorMessage(reason));
      }
    } finally {
      if (request === ipRequestId.current) setIpLoading(false);
    }
  }

  useEffect(() => {
    void loadIpInfo();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!native) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<SpeedProgress>("speed-test-progress", (event) => {
      if (disposed || !activeRun.current || event.payload.runId !== activeRun.current || event.payload.stage !== phase.current) return;
      const { stage: sampleStage, mbps } = event.payload;
      if (sampleStage !== "download" && sampleStage !== "upload") return;
      setLiveBytes(event.payload.bytes);
      setLiveMbps(mbps);
      setSamples((current) => ({
        ...current,
        [sampleStage]: [...current[sampleStage], mbps].slice(-80),
      }));
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    }).catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [native]);

  const selectNode = (next: SpeedTestNode) => {
    if (running) return;
    setNode(next);
    setLiveBytes(0);
    setResult(null);
    setError("");
    setGaugeView("download");
    setSamples({ download: [], upload: [] });
    setLiveMbps(undefined);
  };

  function stop() {
    cancelRun();
    setStage(null);
    setError("");
    setLiveMbps(undefined);
    setResult((current) => current ? { ...current, notes: [...current.notes, "已停止测速"] } : null);
  }

  async function start(override?: SpeedTestNode) {
    if (running || activeRun.current || !native) return;
    const selected = override ?? node;
    if (override && override !== node) {
      setNode(override);
      setLiveBytes(0);
      setResult(null);
      setError("");
      setGaugeView("download");
      setSamples({ download: [], upload: [] });
      setLiveMbps(undefined);
    }
    const currentRun = crypto.randomUUID();
    const active = () => currentRun === activeRun.current;
    function begin(next: SpeedTestStage) {
      phase.current = next;
      setStage(next);
      setLiveBytes(0);
      setLiveMbps(undefined);
    }
    const snapshot: SpeedTestSnapshot = { node: selected, notes: [] };
    const notes: string[] = [];
    const publish = () => {
      if (active()) setResult({ ...snapshot, notes: [...notes] });
    };

    activeRun.current = currentRun;
    setError("");
    setGaugeView("download");
    setSamples({ download: [], upload: [] });
    setLiveMbps(undefined);
    setResult({ ...snapshot });

    begin("latency");
    try {
      const latency = await speedTestApi.latency(selected, currentRun);
      if (!active()) return;
      snapshot.latencyMs = latency.latencyMs;
      snapshot.jitterMs = latency.jitterMs;
      if (latency.samples && latency.samples < 5) notes.push("延迟有效样本 " + latency.samples + "/5");
      publish();
    } catch (reason) {
      if (!active()) return;
      notes.push(`延迟测试失败：${errorMessage(reason)}`);
      publish();
    }

    begin("download");
    try {
      const download = await speedTestApi.download(selected, currentRun);
      if (!active()) return;
      snapshot.downloadMbps = download.mbps;
      snapshot.downloadBytes = download.bytes;
      publish();
      setSamples((current) => current.download.length
        ? current
        : { ...current, download: [download.mbps] });
    } catch (reason) {
      if (!active()) return;
      notes.push(`下载测试失败：${errorMessage(reason)}`);
      publish();
    }

    if (selected === "domestic") {
      notes.push("国内节点暂未提供上传测试，仅返回延迟与下载结果");
      publish();
    } else {
      begin("upload");
      try {
        const upload = await speedTestApi.upload(selected, currentRun);
        if (!active()) return;
        snapshot.uploadMbps = upload.mbps;
        snapshot.uploadBytes = upload.bytes;
        snapshot.smallSample = upload.smallSample;
        if (upload.smallSample) notes.push("上传主节点不可用，已通过 httpbun 验证 3 个 8 KiB 小包。小包速度受延迟影响较大，仅作为连通性参考。");
        publish();
        setSamples((current) => current.upload.length
          ? current
          : { ...current, upload: [upload.mbps] });
      } catch (reason) {
        if (!active()) return;
        notes.push(`上传测试失败：${errorMessage(reason)}`);
        publish();
      }
    }
    if (!active()) return;
    setStage(null);
    activeRun.current = null;
    phase.current = null;
    setLiveMbps(undefined);
    if (snapshot.downloadMbps === undefined && snapshot.uploadMbps !== undefined) setGaugeView("upload");

    if (snapshot.latencyMs === undefined && snapshot.downloadMbps === undefined && snapshot.uploadMbps === undefined) {
      setError(notes.join("；") || "测速失败，请检查网络连接");
      setResult(null);
    }
  }

  const gaugeMetric: GaugeMetric = stage === "upload" ? "upload" : stage === "download" ? "download" : gaugeView;
  const gaugeValue = stage === "download" || stage === "upload"
    ? liveMbps
    : gaugeMetric === "download" ? result?.downloadMbps : result?.uploadMbps;
  const gaugeLabel = stage === "latency"
    ? "正在测试延迟"
    : gaugeMetric === "download"
      ? stage === "download" ? "实时下载速度" : "下载速度"
      : stage === "upload" ? "实时上传速度" : result?.smallSample ? "小包上传参考" : "上传速度";
  const activeSamples = stage === "upload"
    ? samples.upload
    : stage === "download"
      ? samples.download
      : gaugeView === "upload" ? samples.upload : samples.download;
  const chartTitle = gaugeMetric === "download" ? "下载速度曲线" : "上传速度曲线";
  const chartPlaceholder = stage === "latency"
    ? "正在测试延迟…"
    : running
      ? gaugeMetric === "download" ? "等待下载数据…" : "等待上传数据…"
      : "开始测速后显示实时速度曲线";
  const peakValue = Math.max(gaugeValue ?? 0, ...activeSamples, 1);
  const gaugeScale = niceSpeedScale(peakValue);
  const chartPeak = activeSamples.length ? Math.max(...activeSamples) : 0;
  const uploadAvailable = result?.uploadMbps !== undefined || samples.upload.length > 0;
  const ipLocation = ipInfo
    ? [ipInfo.country === "CN" ? "中国" : ipInfo.country, ipInfo.region, ipInfo.city].filter(Boolean).join(" ") || "未知"
    : "";

  function copyIp() {
    if (!ipInfo) return;
    void navigator.clipboard.writeText(ipInfo.ip).then(
      () => toast.success("已复制 IP 地址"),
      () => toast.error("无法访问剪贴板"),
    );
  }

  function openIpMap() {
    if (!ipLocation || ipLocation === "未知") return;
    void speedTestApi.openMap(ipLocation).then(
      () => undefined,
      (reason) => toast.error("无法打开地图", { description: errorMessage(reason) }),
    );
  }

  return (
    <div className="@container min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-4 px-4 py-4 @min-[800px]:px-6">
        <section className="rounded-2xl border border-border bg-panel p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-[13px] font-semibold">IP 信息</h2>
              <p className="mt-0.5 text-[11px] text-muted-foreground">自动识别当前网络的公网 IP、归属地和运营商。</p>
            </div>
            <Button variant="ghost" size="sm" onClick={() => void loadIpInfo()} disabled={!native || ipLoading}>
              <RefreshCw className={cn("size-3.5", ipLoading && "animate-spin")} />重新识别
            </Button>
          </div>
          {!native ? (
            <p className="mt-3 rounded-xl border border-border bg-panel-subtle px-4 py-3 text-[11px] leading-5 text-muted-foreground">
              IP 信息识别需要在 YBox 桌面应用中运行。
            </p>
          ) : ipLoading && !ipInfo ? (
            <p role="status" className="mt-3 flex items-center gap-2 rounded-xl border border-border bg-panel-subtle px-4 py-3 text-xs text-muted-foreground">
              <LoaderCircle className="size-4 animate-spin" />正在识别 IP 信息…
            </p>
          ) : ipError ? (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-danger/20 bg-danger-soft px-4 py-3 text-xs text-danger">
              <span className="min-w-0 break-words">IP 识别失败：{ipError}</span>
              <Button variant="secondary" size="sm" onClick={() => void loadIpInfo()} disabled={ipLoading}>重试</Button>
            </div>
          ) : ipInfo ? (
            <div className="mt-3 grid gap-3 @min-[720px]:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1fr)]">
              <div className="rounded-xl border border-border bg-panel-subtle p-3">
                <p className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                  <Network className="size-3.5" />公网 IP
                </p>
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  <span className="font-mono text-base font-semibold">{ipInfo.ip}</span>
                  <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{ipInfo.family}</span>
                  <button
                    type="button"
                    onClick={copyIp}
                    aria-label="复制 IP 地址"
                    title="复制 IP 地址"
                    className="ml-auto grid size-6 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <Copy className="size-3.5" />
                  </button>
                </div>
                <p className="mt-1 text-[10px] text-muted-foreground">来源：{ipInfo.source}</p>
              </div>
              <button
                type="button"
                onClick={openIpMap}
                disabled={!ipLocation || ipLocation === "未知"}
                aria-label={`在地图中查看 ${ipLocation}`}
                title="在高德地图中查看"
                className="group rounded-xl border border-border bg-panel-subtle p-3 text-left transition-colors hover:border-border-strong hover:bg-muted/50 disabled:cursor-not-allowed disabled:opacity-70"
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                    <MapPin className="size-3.5" />归属地
                  </span>
                  <span className="flex items-center gap-1 text-[10px] text-muted-foreground group-hover:text-primary">
                    <Map className="size-3" />在地图中查看
                  </span>
                </span>
                <span className="mt-1.5 block break-words text-sm font-medium">{ipLocation}</span>
                {ipInfo.timezone && <span className="mt-1 block text-[10px] text-muted-foreground">时区：{ipInfo.timezone}</span>}
              </button>
              <div className="rounded-xl border border-border bg-panel-subtle p-3">
                <p className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                  <Wifi className="size-3.5" />运营商
                </p>
                <p className="mt-1.5 break-words text-sm font-medium">{ipInfo.isp || "未知"}</p>
              </div>
            </div>
          ) : null}
        </section>

        <section className="rounded-2xl border border-border bg-panel p-4">
          <div className="mb-3">
            <h2 className="text-[13px] font-semibold">测速节点</h2>
            <p className="mt-0.5 text-[11px] text-muted-foreground">测试当前网络到公共节点的表现，包含有线和 Wi-Fi 连接。</p>
          </div>
          <div role="radiogroup" aria-label="测速节点" className="grid gap-3 @min-[600px]:grid-cols-2">
            {nodeOptions.map(({ value, label, description, icon: Icon }) => {
              const selected = node === value;
              return (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={running}
                  onClick={() => selectNode(value)}
                  className={cn(
                    "flex items-center gap-3 rounded-xl border-2 px-3 py-3 text-left transition-colors disabled:opacity-60",
                    selected ? "border-foreground bg-panel-subtle" : "border-border hover:border-border-strong",
                  )}
                >
                  <span className={cn(
                    "grid size-9 shrink-0 place-items-center rounded-lg",
                    selected ? "bg-primary-soft text-primary" : "bg-muted text-muted-foreground",
                  )}>
                    <Icon className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs font-medium leading-5">{label}</span>
                    <span className="mt-0.5 block truncate text-[11px] leading-4 text-muted-foreground">{description}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        <section className="flex flex-col gap-4 rounded-2xl border border-border bg-panel p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-[13px] font-semibold">网络测速</h2>
              <p className="mt-0.5 text-[11px] leading-5 text-muted-foreground">
                {node === "domestic" ? "HTTP 延迟与下载 · 下载样本最多 20 MiB" : "HTTP 延迟、下载与上传 · 下载最多 20 MiB，上传最多 2 MiB"}
              </p>
            </div>
            {running ? (
              <Button variant="secondary" onClick={stop}>
                <Square className="size-3.5" />停止测速
              </Button>
            ) : (
              <Button variant="default" onClick={() => void start()} disabled={!native}>
                <Gauge className="size-4" />开始测速
              </Button>
            )}
          </div>

          {!native && (
            <p className="rounded-xl border border-border bg-panel-subtle px-4 py-3 text-[11px] leading-5 text-muted-foreground">
              Wi-Fi 测速需要在 YBox 桌面应用中运行。
            </p>
          )}
          {running && stage && (
            <div className="space-y-2 rounded-xl border border-border bg-panel-subtle px-4 py-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span role="status" className="flex items-center gap-2">
                  <LoaderCircle className="size-4 animate-spin" />
                  {stage === "latency" ? 1 : stage === "download" ? 2 : 3}/{node === "domestic" ? 2 : 3} · {stageNotes[stage]}
                </span>
                {stage !== "latency" && <span className="tabular-nums text-muted-foreground">
                  {stage === "download" ? "已下载" : "已提交"} {formatBytes(liveBytes)}
                  {stage === "upload" && liveBytes >= 2097152 ? " · 等待节点响应" : ""}
                </span>}
              </div>
              <div className="flex gap-1" aria-hidden>
                {["latency", "download", ...(node === "overseas" ? ["upload"] : [])].map((step, index, steps) => (
                  <span key={step} className={cn("h-1 flex-1 rounded-full", index <= steps.indexOf(stage) ? "bg-primary" : "bg-muted")} />
                ))}
              </div>
            </div>
          )}
          {error && <p role="alert" className="rounded-xl border border-danger/20 bg-danger-soft px-4 py-3 text-xs leading-5 text-danger">{error}</p>}

          <div className="grid gap-4 @min-[760px]:grid-cols-[280px_minmax(0,1fr)]">
            <div className="flex flex-col items-center justify-center rounded-xl border border-border bg-panel-subtle p-4">
              <SpeedGauge value={gaugeValue} max={gaugeScale} label={gaugeLabel} pending={stage === "latency"} />
              {!running && result && (
                <div role="group" aria-label="仪表指标" className="mt-3 flex items-center gap-0.5 rounded-lg bg-muted p-0.5">
                  <button
                    type="button"
                    aria-pressed={gaugeView === "download"}
                    onClick={() => setGaugeView("download")}
                    className={cn(
                      "rounded-md px-2.5 py-1 text-[11px] transition-colors",
                      gaugeView === "download" ? "bg-panel font-semibold text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    下载
                  </button>
                  <button
                    type="button"
                    aria-pressed={gaugeView === "upload"}
                    disabled={!uploadAvailable}
                    onClick={() => setGaugeView("upload")}
                    className={cn(
                      "rounded-md px-2.5 py-1 text-[11px] transition-colors disabled:opacity-40",
                      gaugeView === "upload" ? "bg-panel font-semibold text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    上传
                  </button>
                </div>
              )}
            </div>
            <div className="flex min-w-0 flex-col rounded-xl border border-border bg-panel-subtle p-4">
              <div className="mb-2 flex items-center justify-between gap-3">
                <h3 className="text-xs font-medium">{chartTitle}</h3>
                {chartPeak > 0 && (
                  <span className="text-[11px] text-muted-foreground">峰值 {formatMetric(chartPeak, 2)} Mbps</span>
                )}
              </div>
              <SpeedChart samples={activeSamples} placeholder={chartPlaceholder} active={running} />
            </div>
          </div>

          <div className="grid gap-3 @min-[620px]:grid-cols-3">
            <MetricCard
              label="延迟"
              value={result?.latencyMs}
              unit="ms"
              detail={result?.jitterMs != null ? `抖动 ${result.jitterMs} ms` : undefined}
              pending={stage === "latency"}
              icon={Timer}
            />
            <MetricCard
              label="下载"
              value={result?.downloadMbps}
              unit="Mbps"
              detail={result?.downloadBytes != null ? `已下载 ${formatBytes(result.downloadBytes)}` : undefined}
              pending={stage === "download"}
              icon={ArrowDownToLine}
            />
            <MetricCard
              label={result?.smallSample ? "上传（小包参考）" : "上传"}
              value={result?.uploadMbps}
              unit="Mbps"
              detail={result?.uploadBytes != null ? `已上传 ${formatBytes(result.uploadBytes)}` : result && !running && result.uploadMbps === undefined ? "未获取到上传数据" : undefined}
              pending={stage === "upload"}
              icon={ArrowUpFromLine}
            />
          </div>

          {result && (result.notes.length > 0 || !running) && (
            <div className="space-y-1 rounded-xl border border-border bg-panel-subtle px-4 py-3 text-[11px] leading-5 text-muted-foreground">
              <p className="font-medium text-foreground">当前节点：{result.node === "domestic" ? "国内节点" : "国外节点"}</p>
              {result.notes.map((note, index) => <p key={index}>{note}</p>)}
            </div>
          )}

          <p className="text-[11px] leading-5 text-muted-foreground">
            延迟取连接预热后的 HTTP 响应时间中位数。上传主节点连接失败时自动切换到 httpbun 小包测试。上传曲线为客户端估算，最终速度包含节点响应时间。结果受线路和节点负载影响，不代表路由器的无线协商速率。
          </p>
        </section>
      </div>
    </div>
  );
}
