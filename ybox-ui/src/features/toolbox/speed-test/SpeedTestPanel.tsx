import { useEffect, useRef, useState } from "react";
import {
  Activity,
  ArrowDownToLine,
  ArrowUpFromLine,
  ChevronDown,
  ChevronRight,
  Copy,
  Gauge,
  LoaderCircle,
  Square,
  Timer,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/Button";
import { cn, formatBytes } from "@/lib/utils";
import { downloadLimit, routeTitle } from "./speed-analysis";
import { SpeedChart } from "./SpeedChart";
import { SpeedGauge, niceSpeedScale } from "./SpeedGauge";
import { SpeedAnalysis, SpeedOptionsPanel } from "./SpeedOptionsPanel";
import type { SpeedTestController, useSpeedTest } from "./useSpeedTest";

const status = {
  idle: "等待测速", latency: "正在测量延迟", download: "正在下载", upload: "正在上传",
  completed: "测速完成", cancelled: "已取消测速", error: "测速失败",
};

const directions = [
  { id: "download", label: "下载", icon: ArrowDownToLine, color: "#10b7cf" },
  { id: "upload", label: "上传", icon: ArrowUpFromLine, color: "#8973e8" },
] as const;


const stageSteps = [
  { id: "latency", label: "延迟" },
  { id: "download", label: "下载" },
  { id: "upload", label: "上传" },
] as const;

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

function StageProgress({ state, metrics, samples, lite, node, streams }: {
  streams: number;
  node: ReturnType<typeof useSpeedTest>["node"];
  state: ReturnType<typeof useSpeedTest>["state"];
  metrics: ReturnType<typeof useSpeedTest>["metrics"];
  samples: ReturnType<typeof useSpeedTest>["samples"];
  lite: boolean;
}) {
  const [now, setNow] = useState(() => performance.now());
  const startedRef = useRef(performance.now());
  useEffect(() => {
    startedRef.current = performance.now();
    setNow(performance.now());
    const timer = window.setInterval(() => setNow(performance.now()), 500);
    return () => window.clearInterval(timer);
  }, [state]);
  const elapsedSeconds = Math.max(0, (now - startedRef.current) / 1000);
  let percent = 0;
  let detail = "";
  let eta = "";
  if (state === "latency") {
    const count = metrics.samples ?? 0;
    percent = Math.min(100, (count / 20) * 100);
    detail = `采样 ${count} / 20`;
    if (count > 0) eta = `预计剩余约 ${Math.max(0, Math.ceil((elapsedSeconds / count) * (20 - count)))} s`;
  } else if (state === "download" || state === "upload") {
    const maxBytes = state === "download"
      ? downloadLimit(node,lite,streams) * 1024 * 1024
      : (lite ? 512 * 1024 : 16 * 1024 * 1024);
    const latest = samples[state].at(-1);
    const bytes = latest?.bytes ?? 0;
    percent = Math.min(100, (bytes / maxBytes) * 100);
    detail = latest ? "有效样本 " + formatBytes(bytes) + " · 流量上限 " + formatBytes(maxBytes) : "连接预热中";
    if(latest && latest.mbps>0 && bytes<maxBytes){
      const seconds=Math.min((maxBytes-bytes)*8/(latest.mbps*1_000_000),(state==="download"?12:5)-latest.elapsedMs/1000);
      eta=seconds>0?"预计剩余约 "+Math.ceil(seconds)+" s":"等待最终数据";
    }
  }
  return (
    <div aria-label="测速进度" className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
      <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)} className="h-1.5 w-28 overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${percent}%` }} />
      </div>
      <span className="tabular-nums">{detail}{percent > 0 ? ` · ${Math.round(percent)}%` : ""}</span>
      <span className="tabular-nums">{elapsedSeconds.toFixed(1)} s</span>
      {eta && <span>{eta}</span>}
    </div>
  );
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


export function SpeedTestPanel({
  test,
  native,
  collapsed,
  onToggleCollapse,
}: {
  test: SpeedTestController;
  native: boolean;
  collapsed: boolean;
  onToggleCollapse: () => void;
}) {
  const { settings, rounds, resolved, retried, measuredAt, node, lite, selectLite, previous, state, running, stopping, metrics, samples, view, setView, error, failedStage, selectNode, start, stop, retryFailedStage } = test;
  const direction = state === "upload" || state === "download" ? state : view;
  const data = (id: "download" | "upload") => metrics[id] ?? samples[id].at(-1);
  const current = data(direction);
  const scale = niceSpeedScale(Math.max(0, current?.mbps ?? 0, ...samples[direction].map(s => s.mbps)));
  const gauge = directions[direction === "download" ? 0 : 1];
  async function copyResult() {
    if (!metrics.download || !metrics.upload || metrics.latencyMs == null || metrics.jitterMs == null) return;
    const lines = [
      "YBox 网络测速 · " + (lite ? "省流量" : "标准") + " · " + routeTitle(resolved ?? node),
      "下载 " + metrics.download.mbps.toFixed(2) + " Mbps",
      "上传 " + metrics.upload.mbps.toFixed(2) + " Mbps",
      "HTTP Ping " + metrics.latencyMs.toFixed(2) + " ms" + (metrics.p95Ms!=null?" · P95 "+metrics.p95Ms.toFixed(2)+" ms":"")+(retried?" · 分段重试":""),
      "Jitter " + metrics.jitterMs.toFixed(2) + " ms",
      ...(settings.triple ? ["三轮中位数"] : []),
      ...([metrics.download, metrics.upload].flatMap((result,i) => result.loaded
        ? [(i ? "上传" : "下载") + "负载延迟 " + result.loaded.latencyMs.toFixed(2) + " ms"] : [])),
    ];
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      toast.success("已复制测速结果");
    } catch { toast.error("无法访问剪贴板"); }
  }
  function stageStatus(id: (typeof stageSteps)[number]["id"]): "done" | "active" | "error" | "pending" {
    if (state === "completed") return "done";
    if (state === "error") {
      if (failedStage === id) return "error";
      if (id === "latency" && metrics.latencyMs != null) return "done";
      if (id === "download" && metrics.download) return "done";
      return "pending";
    }
    if (!running) return "pending";
    if (state === id) return "active";
    const order: readonly string[] = stageSteps.map((step) => step.id);
    return order.indexOf(id) < order.indexOf(state) ? "done" : "pending";
  }

  return (
        <section id="speed-test-panel" aria-label="网络测速" className="space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-base font-semibold">网络测速</h2>
            <span role="status" className={cn("flex items-center gap-1.5 text-xs",
              state === "error" ? "text-danger" : state === "completed" ? "text-success" : "text-muted-foreground")}>
              {running && <LoaderCircle size={14} className="motion-safe:animate-spin" />}
              {stopping ? "正在取消" : running && node === "auto" && !resolved ? "正在优选国内节点" : status[state]}
            </span>
            {running && <StageProgress streams={settings.streams} key={state} state={state} metrics={metrics} samples={samples} lite={lite} node={node} />}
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
            <button
              type="button"
              aria-label={`${collapsed ? "展开" : "折叠"}网页测速`}
              onClick={onToggleCollapse}
              className="grid size-7 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              {collapsed ? <ChevronRight className="size-4" /> : <ChevronDown className="size-4" />}
            </button>
          </div>
          {!collapsed && (<>
          <SpeedOptionsPanel test={test} />
          {node === "custom" && settings.mode !== "system" && <p className="text-xs text-warning">自定义节点需要校验目标地址，请在「当前出口」选择系统路由。该模式不会使用应用层代理。</p>}
          {(metrics.path || metrics.download?.path || metrics.upload?.path) && <div className="flex flex-wrap gap-x-4 gap-y-1 rounded-lg bg-panel-subtle px-3 py-2 text-xs">
            {metrics.path && <span>延迟 · {metrics.path.label}</span>}
            {metrics.download?.path && <span>下载 · {metrics.download.path.label}</span>}
            {metrics.upload?.path && <span>上传 · {metrics.upload.path.label}</span>}
            {metrics.download?.exit && <strong className="tabular-nums">下载出口 {metrics.download.exit.ip}</strong>}
            {new Set(rounds.flatMap(r => [r.exit?.ip,r.download.exit?.ip]).filter(Boolean)).size > 1 && <span className="text-warning">测速期间检测到多个出口，建议检查代理分流后重测。</span>}
          </div>}
          {!native && <p className="text-xs text-muted-foreground">网络测速需要在 YBox 桌面应用中运行。</p>}
          {error && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-danger-soft p-3 text-xs text-danger">
            <span className="break-words">{error}</span>
            <div className="flex flex-wrap items-center gap-2">
              {!settings.triple && failedStage === "upload" && metrics.download && metrics.latencyMs != null && metrics.jitterMs != null && (
                <Button size="sm" onClick={() => void retryFailedStage()}>仅重试上传</Button>
              )}
              {!settings.triple && failedStage === "download" && metrics.latencyMs != null && metrics.jitterMs != null && (
                <Button size="sm" onClick={() => void retryFailedStage()}>仅重试下载</Button>
              )}
              {node === "overseas" ? <Button size="sm" onClick={() => void start("domestic")}>改用默认线路重试</Button> : <Button size="sm" onClick={()=>void start("overseas")}>改用 Cloudflare 重试</Button>}
              {!settings.triple && failedStage!=="latency"&&<span>超过 2 分钟将重新测试全部阶段</span>}
            </div>
          </div>}
          {(running || state === "error" || state === "completed") && (
            <div role="list" aria-label="测速阶段" className="flex flex-wrap items-center gap-2 text-[11px]">
              {stageSteps.map((step, index) => {
                const stepState = stageStatus(step.id);
                return (
                  <div key={step.id} role="listitem" className="flex items-center gap-2">
                    {index > 0 && <span className="text-muted-foreground">→</span>}
                    <span className={cn(
                      "inline-flex items-center gap-1 rounded-md border px-2 py-1",
                      stepState === "done" && "border-success/30 bg-success-soft text-success",
                      stepState === "active" && "border-primary/40 bg-primary/10 text-primary",
                      stepState === "error" && "border-danger/30 bg-danger-soft text-danger",
                      stepState === "pending" && "border-border bg-panel-subtle text-muted-foreground",
                    )}>
                      {stepState === "active" && <LoaderCircle className="size-3 animate-spin" />}
                      {stepState === "done" && "✓ "}
                      {step.label}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[13px] font-semibold">网页测速</h3>
            <span className="text-[11px] text-muted-foreground">{settings.mode === "proxy" ? "仅系统代理" : settings.mode === "system" ? "系统路由" : "自动跟随系统"} · 下行青色 · 上行紫色</span>
          </div>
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
              <LatencyCard label="HTTP Ping 延迟" value={metrics.latencyMs} icon={Timer}
                detail={metrics.samples ? "有效采样 " + metrics.samples + " / 20"+(metrics.p95Ms!=null?" · P95 "+metrics.p95Ms.toFixed(2)+" ms":"") : "HTTP 响应时间"} />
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
                  <SpeedChart key={samples[id].length ? "measured" : "empty"} durationMs={rounds.at(-1)?.[id].elapsedMs ?? metrics[id]?.elapsedMs} samples={samples[id]} label={label} color={color} />
                </div>;
              })}
            </div>
          </div>
          <div className="flex flex-wrap justify-between gap-1 text-[11px] leading-5 text-muted-foreground">
            <span>{routeTitle(resolved ?? node)}</span>
            <span>{lite ? "短样本 · 下载最多 4 MiB · 上传最多 512 KiB" : "含预热 · 下载最多 "+downloadLimit(node,lite,settings.streams)+" MiB · 上传最多 16 MiB"}</span>
          </div>
          {state==="completed" && <SpeedAnalysis test={test} />}
          {state==="completed" && <div className="flex flex-wrap gap-3 text-[11px] text-muted-foreground">
            {retried && <span className="text-warning">分段重试</span>}
            {stageSteps.map(({id,label})=><span key={id}>{label} {measuredAt[id]?new Date(measuredAt[id]!).toLocaleTimeString("zh-CN",{hour12:false}):""}
              {id!=="latency"&&metrics[id]?.connections?" · "+metrics[id]?.connections+" 路并发":""}
              {id!=="latency"&&(metrics[id]?.elapsedMs??1000)<1000?" · 样本不足 1 秒，仅供参考":""}</span>)}
          </div>}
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
          </>)}
        </section>
  );
}
