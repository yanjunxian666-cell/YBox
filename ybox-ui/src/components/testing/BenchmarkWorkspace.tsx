import { invoke } from "@tauri-apps/api/core";
import { Copy, Download, Gauge, LoaderCircle, Play } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { cn, downloadFile } from "../../lib/utils";
import { isTauri } from "../../services/tauri";
import { Button } from "../ui/Button";

const profiles = [
  { id: "smoke", title: "冒烟", requests: 8, concurrency: 1 },
  { id: "light", title: "轻量", requests: 20, concurrency: 2 },
  { id: "standard", title: "标准", requests: 40, concurrency: 3 },
  { id: "pressure", title: "压力", requests: 80, concurrency: 4 },
] as const;

type ProfileId = (typeof profiles)[number]["id"];
type View = "benchmark" | "history";

interface BenchmarkSample {
  elapsedMs: number;
  latencyMs: number;
  status: number | null;
  error: string | null;
}

interface BenchmarkResult {
  preset: ProfileId;
  plannedRequests: number;
  concurrency: number;
  durationMs: number;
  samples: BenchmarkSample[];
}

interface BenchmarkReport extends BenchmarkResult {
  id: string;
  completedAt: string;
}

const historyKey = "ybox.testing.localBenchmarks.v1";
const historyLimit = 20;

function readHistory(): BenchmarkReport[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(historyKey) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item) =>
      typeof item?.id === "string" &&
      typeof item.completedAt === "string" &&
      Number.isFinite(item.durationMs) &&
      item.durationMs > 0 &&
      Array.isArray(item.samples) &&
      item.samples.length <= 80 &&
      item.samples.every((sample: BenchmarkSample) =>
        sample && Number.isFinite(sample.elapsedMs) && Number.isFinite(sample.latencyMs),
      ) &&
      profiles.some(({ id }) => id === item.preset),
    ).slice(0, historyLimit);
  } catch {
    return [];
  }
}

function summarize(result?: BenchmarkResult) {
  const samples = result?.samples ?? [];
  const durations = samples.map(({ latencyMs }) => latencyMs).sort((left, right) => left - right);
  const completed = samples.length;
  const succeeded = samples.filter(({ error }) => !error).length;
  const durationMs = result?.durationMs ?? 0;
  const average = completed ? durations.reduce((sum, value) => sum + value, 0) / completed : 0;
  return {
    completed,
    succeeded,
    failed: completed - succeeded,
    requestsPerSecond: durationMs > 0 ? completed * 1000 / durationMs : 0,
    successRate: completed ? succeeded * 100 / completed : 0,
    durationMs,
    min: durations[0] ?? 0,
    average,
    p99: durations[Math.ceil(completed * 0.99) - 1] ?? 0,
    max: durations.at(-1) ?? 0,
  };
}

function chartValues(result?: BenchmarkResult) {
  if (!result?.samples.length || result.durationMs <= 0) return { rates: [], latencies: [] };
  const bucketCount = Math.min(12, result.samples.length);
  const buckets: BenchmarkSample[][] = Array.from({ length: bucketCount }, () => []);
  for (const sample of result.samples) {
    const index = Math.min(bucketCount - 1, Math.floor(sample.elapsedMs / result.durationMs * bucketCount));
    buckets[index].push(sample);
  }
  const secondsPerBucket = result.durationMs / bucketCount / 1000;
  return {
    rates: buckets.map((bucket) => bucket.length / secondsPerBucket),
    latencies: buckets.map((bucket) => bucket.length
      ? bucket.reduce((sum, sample) => sum + sample.latencyMs, 0) / bucket.length
      : 0),
  };
}

function formatMilliseconds(value: number) {
  return `${value.toFixed(value >= 10 ? 1 : 2)} ms`;
}

function formatReportTime(value: string) {
  return new Date(value).toLocaleString("zh-CN", { hour12: false });
}

export function BenchmarkWorkspace({ onOpenAssertions }: { onOpenAssertions?: () => void }) {
  const [tab, setTab] = useState<View>("benchmark");
  const [profile, setProfile] = useState<ProfileId>("light");
  const [history, setHistory] = useState(readHistory);
  const [selected, setSelected] = useState<string>();
  const [latest, setLatest] = useState<BenchmarkReport>();
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const currentProfile = profiles.find(({ id }) => id === profile)!;
  const desktop = isTauri();
  const selectedReport = history.find(({ id }) => id === selected) ?? history[0];

  const run = async () => {
    if (running || !desktop) return;
    setRunning(true);
    setError("");
    try {
      const result = await invoke<BenchmarkResult>("run_local_benchmark", { preset: profile });
      const report = { ...result, id: crypto.randomUUID(), completedAt: new Date().toISOString() };
      const next = [report, ...history].slice(0, historyLimit);
      setLatest(report);
      setSelected(report.id);
      setHistory(next);
      try {
        localStorage.setItem(historyKey, JSON.stringify(next));
      } catch {
        toast.error("历史报告无法保存至本机");
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setRunning(false);
    }
  };

  return (
    <section className="@container flex min-h-0 flex-1 flex-col overflow-hidden" aria-label="接口测试工作台">
      <nav className="flex h-10 shrink-0 items-stretch gap-4 border-b border-border px-4 text-xs" aria-label="接口测试视图">
        <button type="button" aria-current={tab === "benchmark" ? "page" : undefined} className={viewButton(tab === "benchmark")} onClick={() => setTab("benchmark")}>压测台</button>
        <button type="button" aria-current={tab === "history" ? "page" : undefined} className={viewButton(tab === "history")} onClick={() => setTab("history")}>历史报告 ({history.length})</button>
        {onOpenAssertions && <button type="button" className={viewButton(false)} onClick={onOpenAssertions}>请求断言</button>}
      </nav>
      {tab === "benchmark" ? (
        <div className="grid min-h-0 flex-1 gap-2 overflow-auto p-3 @min-[680px]:grid-cols-[minmax(200px,30%)_minmax(0,1fr)]">
          <aside className="flex min-h-0 min-w-0 flex-col rounded-xl border border-border p-3">
            <div>
              <h2 className="text-xs font-medium text-muted-foreground">场景</h2>
              <div className="mt-2 flex flex-wrap gap-1.5" aria-label="基准场景">
                {profiles.map((item) => (
                  <Button key={item.id} size="sm" variant={item.id === profile ? "default" : "secondary"} aria-pressed={item.id === profile} onClick={() => setProfile(item.id)} disabled={running}>{item.title}</Button>
                ))}
              </div>
              <dl className="mt-4 space-y-2.5 text-xs">
                <Definition label="请求"><span className="font-mono text-success">GET</span> YBox 内置 HTTP</Definition>
                <Definition label="模式">按次数</Definition>
                <Definition label="并发">{currentProfile.concurrency}</Definition>
                <Definition label="总次数">{currentProfile.requests}</Definition>
                <Definition label="单次超时">1,000 ms</Definition>
                <Definition label="成功判定">HTTP 200 与预期响应</Definition>
              </dl>
              <p className="mt-4 text-xs leading-5 text-muted-foreground">每次运行时，YBox 会在本机回环地址创建临时端点并测量 HTTP 往返。</p>
            </div>
            <div className="mt-auto pt-4">
              {!desktop && <p className="mb-2 text-xs text-muted-foreground" role="status">请使用桌面应用运行本地基准。</p>}
              {error && <p className="mb-2 text-xs text-danger" role="alert">{error}</p>}
              <Button type="button" className="w-full" variant="default" onClick={() => void run()} disabled={!desktop || running}>
                {running ? <LoaderCircle className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
                {running ? "正在测量…" : "开始本地基准"}
              </Button>
            </div>
          </aside>
          <div className="min-h-0 min-w-0 overflow-auto rounded-xl border border-border p-3" aria-busy={running}>
            <BenchmarkDashboard report={latest} />
          </div>
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 gap-2 overflow-auto p-3 @min-[680px]:grid-cols-[minmax(200px,30%)_minmax(0,1fr)]">
          <aside className="min-h-0 min-w-0 overflow-auto rounded-xl border border-border">
            <h2 className="border-b border-border px-3 py-2.5 text-xs font-semibold">本机报告</h2>
            {history.length ? (
              <ul className="divide-y divide-border">
                {history.map((report) => (
                  <li key={report.id}>
                    <button
                      type="button"
                      onClick={() => setSelected(report.id)}
                      aria-current={selectedReport?.id === report.id ? "page" : undefined}
                      className={cn("block w-full px-3 py-2.5 text-left text-xs hover:bg-muted/60", selectedReport?.id === report.id && "bg-muted")}
                    >
                      <span className="block font-medium">{profiles.find(({ id }) => id === report.preset)?.title} · {report.samples.length} 次</span>
                      <span className="mt-1 block text-muted-foreground">{formatReportTime(report.completedAt)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : <p className="p-3 text-xs text-muted-foreground">暂无历史报告</p>}
          </aside>
          <div className="min-h-0 min-w-0 overflow-auto rounded-xl border border-border p-3">
            {selectedReport ? <BenchmarkDashboard report={selectedReport} /> : (
              <div className="flex h-full min-h-28 flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
                <Gauge className="size-6" />运行本地基准后可查看报告
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function viewButton(active: boolean) {
  return cn("shrink-0 border-b-2 px-1", active ? "border-primary font-semibold text-foreground" : "border-transparent text-muted-foreground hover:text-foreground");
}

function Definition({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[4em_minmax(0,1fr)] items-center gap-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 rounded-md border border-border bg-panel-subtle px-2 py-1.5 tabular-nums">{children}</dd>
    </div>
  );
}

function BenchmarkDashboard({ report }: { report?: BenchmarkReport }) {
  const summary = summarize(report);
  const { rates, latencies } = chartValues(report);
  const metrics = [
    { label: "总请求", value: summary.completed },
    { label: "成功", value: summary.succeeded, tone: "text-success" },
    { label: "失败", value: summary.failed, tone: "text-danger" },
    { label: "RPS", value: summary.requestsPerSecond.toFixed(1) },
    { label: "成功率", value: `${summary.successRate.toFixed(1)}%` },
    { label: "最小延迟", value: formatMilliseconds(summary.min) },
    { label: "平均延迟", value: formatMilliseconds(summary.average) },
    { label: "P99", value: formatMilliseconds(summary.p99) },
    { label: "最大延迟", value: formatMilliseconds(summary.max) },
    { label: "耗时", value: formatMilliseconds(summary.durationMs) },
  ];
  const statusCounts = new Map<string, number>();
  for (const sample of report?.samples ?? []) {
    const status = sample.status === null ? "无响应" : String(sample.status);
    statusCounts.set(status, (statusCounts.get(status) ?? 0) + 1);
  }
  const errorSamples = report?.samples.filter(({ error }) => error).slice(0, 4) ?? [];
  const serialize = () => JSON.stringify({ ...report, summary }, null, 2);
  const copyReport = async () => {
    try {
      await navigator.clipboard.writeText(serialize());
      toast.success("已复制报告");
    } catch {
      toast.error("报告无法复制到剪贴板");
    }
  };

  return (
    <>
      {report && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-1 text-xs text-muted-foreground">
          <span>{profiles.find(({ id }) => id === report.preset)?.title} · {report.plannedRequests} 次 · 并发 {report.concurrency}</span>
          <time dateTime={report.completedAt}>{formatReportTime(report.completedAt)}</time>
        </div>
      )}
      <dl className="grid grid-cols-2 gap-2 @min-[680px]:grid-cols-5">
        {metrics.map(({ label, value, tone }) => (
          <div key={label} className="min-w-0 rounded-lg border border-border p-2.5">
            <dt className="text-[11px] text-muted-foreground">{label}</dt>
            <dd className={cn("mt-1 break-words text-base font-semibold tabular-nums", tone)}>{value}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-3 grid gap-2 @min-[680px]:grid-cols-2">
        <MiniChart label="RPS" values={rates} />
        <MiniChart label="平均延迟" values={latencies} unit=" ms" />
      </div>
      <div className="mt-3 grid gap-3 text-xs @min-[680px]:grid-cols-2">
        <div>
          <h2 className="font-medium text-muted-foreground">状态码</h2>
          {statusCounts.size ? (
            <dl className="mt-2 flex flex-wrap gap-1.5">
              {Array.from(statusCounts, ([status, count]) => (
                <div key={status} className="flex items-center gap-2 rounded-md border border-border px-2 py-1">
                  <dt>{status}</dt><dd className="tabular-nums text-muted-foreground">{count}</dd>
                </div>
              ))}
            </dl>
          ) : <p className="mt-2">运行后显示分布</p>}
        </div>
        <div>
          <h2 className="font-medium text-muted-foreground">错误样例</h2>
          {errorSamples.length ? (
            <ul className="mt-1.5 space-y-1">
              {errorSamples.map(({ error, status }, index) => <li key={index}>{status ? `HTTP ${status} · ` : ""}{error}</li>)}
            </ul>
          ) : <p className="mt-2">暂无失败请求</p>}
        </div>
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <Button size="sm" onClick={() => void copyReport()} disabled={!report}><Copy className="size-3" />复制报告</Button>
        <Button size="sm" variant="default" onClick={() => {
          if (report) downloadFile(`ybox-local-benchmark-${report.id}.json`, serialize(), "application/json");
        }} disabled={!report}><Download className="size-3" />导出</Button>
      </div>
    </>
  );
}

function MiniChart({ label, values, unit = "" }: { label: string; values: number[]; unit?: string }) {
  const max = values.length ? Math.max(...values) : 0;
  return (
    <figure className="rounded-lg border border-border p-2.5">
      <figcaption className="text-[11px] text-muted-foreground">{label}{unit}</figcaption>
      <div className="mt-2 flex h-16 items-stretch gap-2">
        <div aria-hidden="true" className="flex min-w-7 flex-col justify-between text-right text-[10px] tabular-nums text-muted-foreground">
          <span>{max.toFixed(1)}</span><span>0</span>
        </div>
        <div
          className="flex min-w-0 flex-1 items-end gap-1 border-y border-border px-1"
          role="img"
          aria-label={values.length ? `${label}分时趋势，最高 ${max.toFixed(1)}${unit}` : `${label}暂无数据`}
        >
          {values.map((value, index) => (
            <span
              key={index}
              title={`${value.toFixed(2)}${unit}`}
              className="min-w-0 flex-1 rounded-t-sm bg-primary/50"
              style={{ height: `${max > 0 ? value / max * 100 : 0}%` }}
            />
          ))}
        </div>
      </div>
    </figure>
  );
}
