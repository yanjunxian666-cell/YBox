import { useEffect, useRef, useState } from "react";
import { useSpeedTest } from "./useSpeedTest";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Copy,
  Activity,
  Gauge,
  LoaderCircle,
  Map,
  MapPin,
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
import { speedTestApi, type IpInfo, type SpeedTestNode } from "./speed-test-api";

const status = {
  idle: "等待测速", latency: "正在测量延迟", download: "正在下载", upload: "正在上传",
  completed: "测速完成", cancelled: "已取消测速", error: "测速失败",
};

const directions = [
  { id: "download", label: "下载", icon: ArrowDownToLine, color: "#10b7cf" },
  { id: "upload", label: "上传", icon: ArrowUpFromLine, color: "#8973e8" },
] as const;

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function Comparison({ label, value, previous, unit }: {
  label: string; value: number; previous: number; unit: "ms" | "Mbps";
}) {
  const change = Number((value - previous).toFixed(2));
  const better = unit === "ms" ? change < 0 : change > 0;
  return <span className="whitespace-nowrap tabular-nums" title={"上次 " + previous.toFixed(2) + " " + unit}>
    {label} <strong className={cn("font-medium", change !== 0 && (better ? "text-success" : "text-danger"))}>
      {change === 0 ? "持平" : (change > 0 ? "+" : "") + change.toFixed(2) + " " + unit}
    </strong>
  </span>;
}

function StageTimer() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const start = performance.now();
    const timer = window.setInterval(() => setSeconds(Math.floor((performance.now() - start) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return <span className="text-xs tabular-nums text-muted-foreground">{seconds} s</span>;
}

function LatencyCard({ label, value, icon: Icon, detail }: {
  label: string; value?: number; icon: LucideIcon; detail: string;
}) {
  return <div className="flex min-w-0 flex-col justify-center gap-3 rounded-xl border border-border bg-panel p-4">
    <div className="flex items-center gap-2 text-xs font-medium"><Icon size={15} className="text-muted-foreground" />{label}</div>
    <div className="flex flex-wrap items-baseline gap-x-1.5">
      <span className="text-2xl font-semibold tabular-nums">{value?.toFixed(2) ?? "—"}</span>
      <span className="text-xs text-muted-foreground">ms</span>
    </div>
    <p className="text-[11px] text-muted-foreground">{detail}</p>
  </div>;
}

export interface SpeedTestCommand {
  id: number;
  action: "start" | "cancel" | "select";
  node?: SpeedTestNode;
}

export function SpeedTestTool({ command }: { command?: SpeedTestCommand } = {}) {
  const native = isTauri();
  const { node, lite, selectLite, previous, state, running, stopping, metrics, samples, view, setView, error, selectNode, start, stop } = useSpeedTest();
  const direction = state === "upload" || state === "download" ? state : view;
  const data = (id: "download" | "upload") => metrics[id] ?? samples[id].at(-1);
  const current = data(direction);
  const scale = niceSpeedScale(Math.max(0, current?.mbps ?? 0, ...samples[direction].map(s => s.mbps)));
  const gauge = directions[direction === "download" ? 0 : 1];
  const [ipInfo, setIpInfo] = useState<IpInfo | null>(null);
  const [ipLoading, setIpLoading] = useState(native);
  const [ipError, setIpError] = useState("");
  const ipRequestId = useRef(0);

  useEffect(() => () => {
    ipRequestId.current += 1;
  }, []);

  useEffect(() => {
    if (!command) return;
    if (command.action === "cancel") {
      void stop();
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

  const ipLocation = ipInfo
    ? [ipInfo.country === "CN" ? "中国" : ipInfo.country, ipInfo.region, ipInfo.city].filter(Boolean).join(" ") || "未知"
    : "";

  async function copyResult() {
    if (!metrics.download || !metrics.upload || metrics.latencyMs == null || metrics.jitterMs == null) return;
    const lines = [
      "YBox 网络测速 · " + (lite ? "省流量" : "标准") + " · " + (node === "domestic" ? "腾讯云镜像 / LibreSpeed 洛杉矶" : "Cloudflare"),
      "下载 " + metrics.download.mbps.toFixed(2) + " Mbps",
      "上传 " + metrics.upload.mbps.toFixed(2) + " Mbps",
      "Ping " + metrics.latencyMs.toFixed(2) + " ms",
      "Jitter " + metrics.jitterMs.toFixed(2) + " ms",
    ];
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      toast.success("已复制测速结果");
    } catch { toast.error("无法访问剪贴板"); }
  }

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
        <section aria-label="网络测速" className="space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-base font-semibold">网络测速</h2>
            <span role="status" className={cn("flex items-center gap-1.5 text-xs",
              state === "error" ? "text-danger" : state === "completed" ? "text-success" : "text-muted-foreground")}>
              {running && <LoaderCircle size={14} className="motion-safe:animate-spin" />}
              {stopping ? "正在取消" : status[state]}
            </span>
            {running && <StageTimer key={state} />}
            {state === "completed" && <Button size="sm" variant="ghost" onClick={() => void copyResult()}>
              <Copy size={13} />复制结果
            </Button>}
            <label className="ml-auto flex items-center gap-1.5 text-xs" title="缩小采样量，适合移动热点和慢网络，短样本波动可能更大">
              <input type="checkbox" checked={lite} disabled={running} onChange={e => selectLite(e.target.checked)}
                className="size-3.5 accent-primary" />
              省流量
            </label>
            <div role="radiogroup" aria-label="测速线路" className="flex rounded-lg bg-muted p-0.5">
              {(["domestic", "overseas"] as const).map(id => (
                <button key={id} role="radio" aria-checked={node === id} disabled={running}
                  onClick={() => selectNode(id)} className={cn("rounded-md px-3 py-1.5 text-xs",
                    node === id ? "bg-panel font-medium shadow-xs" : "text-muted-foreground hover:text-foreground")}>
                  {id === "domestic" ? "默认线路" : "Cloudflare"}
                </button>
              ))}
            </div>
            {running ? <Button variant="danger" disabled={stopping} onClick={() => void stop()}>
              <Square size={13} />取消测速
            </Button> : <Button variant="default" disabled={!native} onClick={() => void start()}>
              <Gauge size={15} />{state === "idle" ? "开始测速" : "重新测速"}
            </Button>}
          </div>
          {!native && <p className="text-xs text-muted-foreground">网络测速需要在 YBox 桌面应用中运行。</p>}
          {error && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-danger-soft p-3 text-xs text-danger">
            <span className="break-words">{error}</span>
            {node === "overseas" && <Button size="sm" onClick={() => void start("domestic")}>改用默认线路重试</Button>}
          </div>}
          <div className="grid grid-cols-2 gap-3 @min-[780px]:grid-cols-[minmax(260px,0.95fr)_minmax(154px,0.53fr)_minmax(0,1fr)]">
            <div className="col-span-2 flex min-w-0 flex-col items-center justify-center gap-2 rounded-xl border border-border bg-panel p-3 @min-[500px]:col-span-1 @min-[500px]:row-span-2">
              <SpeedGauge value={current?.mbps} max={current ? scale : 100} label={gauge.label + "速度"} color={gauge.color} />
              <div className="flex items-center gap-1 rounded-lg bg-muted p-0.5">
                {directions.map(({ id, label }) => (
                  <button key={id} aria-pressed={direction === id} onClick={() => setView(id)}
                    disabled={running || !data(id)} className={cn("rounded-md px-4 py-1 text-xs",
                      direction === id ? "bg-panel shadow-xs" : "text-muted-foreground disabled:opacity-60")}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="contents">
              <LatencyCard label="Ping 延迟" value={metrics.latencyMs} icon={Timer}
                detail={metrics.samples ? "有效采样 " + metrics.samples + " / 5" : "HTTP 响应时间"} />
              <LatencyCard label="Jitter 抖动" value={metrics.jitterMs} icon={Activity} detail="相邻延迟差的绝对值均值" />
              {directions.map(({ id, label, color, icon: Icon }, index) => {
                const result = data(id);
                return <div key={id} className={cn("col-span-2 flex min-w-0 flex-col rounded-xl border border-border bg-panel px-4 pb-3 pt-4 @min-[500px]:col-span-1 @min-[780px]:col-start-3",
                  index === 0 ? "@min-[780px]:row-start-1" : "@min-[780px]:row-start-2")}>
                  <div className="flex flex-wrap items-center gap-2 text-xs font-medium">
                    <Icon size={16} style={{ color }} />{label}速度
                    <span className="ml-auto text-[11px] font-normal text-muted-foreground">
                      {result ? (metrics[id] ? "平均 · " : !running ? "未完成 · " : id === "upload" ? "已确认 · " : "已接收 · ") + formatBytes(result.bytes) : state === id ? (id === "upload" ? "等待服务器确认" : "等待响应") : ""}
                    </span>
                  </div>
                  <div className="mt-1.5 flex items-baseline gap-1.5">
                    <span className="text-2xl font-semibold tabular-nums">{result?.mbps.toFixed(2) ?? "—"}</span>
                    <span className="text-xs text-muted-foreground">Mbps</span>
                  </div>
                  <SpeedChart key={samples[id].length ? "measured" : "empty"} durationMs={metrics[id]?.elapsedMs} samples={samples[id]} label={label} color={color} />
                </div>;
              })}
            </div>
          </div>
          <div className="flex flex-wrap justify-between gap-1 text-[11px] leading-5 text-muted-foreground">
            <span>{node === "domestic" ? "延迟和下载 · 腾讯云镜像 / 上传 · LibreSpeed 洛杉矶" : "延迟、下载和上传 · Cloudflare"}</span>
            <span>{lite ? "短样本 · 下载最多 4 MiB · 上传 512 KiB" : "下载最多 20 MiB · 上传 4 MiB 测试数据"}</span>
          </div>
          {state === "completed" && previous && metrics.download && metrics.upload && metrics.latencyMs != null && metrics.jitterMs != null && (
            <div aria-label="与上次测速对比" role="group"
              className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-xl border border-border bg-panel px-4 py-3 text-xs">
              <span className="mr-auto text-muted-foreground">对比上次同线路、同模式 · {new Date(previous.finishedAt).toLocaleTimeString("zh-CN", { hour12: false })}</span>
              <Comparison label="下载" value={metrics.download.mbps} previous={previous.download.mbps} unit="Mbps" />
              <Comparison label="上传" value={metrics.upload.mbps} previous={previous.upload.mbps} unit="Mbps" />
              <Comparison label="延迟" value={metrics.latencyMs} previous={previous.latencyMs} unit="ms" />
              <Comparison label="抖动" value={metrics.jitterMs} previous={previous.jitterMs} unit="ms" />
            </div>
          )}
        </section>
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

      </div>
    </div>
  );
}
