import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Copy, Download, Gauge, LoaderCircle, Play, Square, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { cn, downloadFile } from "@/lib/utils";
import { isTauri } from "@/services/tauri";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { MethodLabel } from "@/features/testing/request/RequestEditor";
import { benchmarkCsv } from "./benchmark-csv";
import { maskUrl } from "@/features/testing/capture/capture-mask";
import { mergeCookies, readCookies } from "@/features/testing/request/cookies";
import { buildRequest, type HttpRequest, type RequestDraft } from "@/features/testing/request/http-client";
import { resolveDraft, type Environment } from "@/features/testing/cases/test-cases";
import { readTestingSection, writeTestingSection } from "@/features/testing/request/testing-storage";

const profiles = [
  { id: "smoke", title: "冒烟", requests: 8, concurrency: 1 },
  { id: "light", title: "轻量", requests: 20, concurrency: 2 },
  { id: "standard", title: "标准", requests: 40, concurrency: 3 },
  { id: "pressure", title: "压力", requests: 80, concurrency: 4 },
] as const;

type ProfileId = (typeof profiles)[number]["id"];
type View = "benchmark" | "history";
type Mode = "target" | "local";
type TargetMode = "count" | "duration";

interface BenchmarkSample {
  elapsedMs: number;
  latencyMs: number;
  status: number | null;
  error: string | null;
}

interface LocalBenchmarkResult {
  preset: ProfileId;
  plannedRequests: number;
  concurrency: number;
  durationMs: number;
  samples: BenchmarkSample[];
}

interface TargetBenchmarkResult {
  method: string;
  url: string;
  plannedRequests: number;
  concurrency: number;
  durationMs: number;
  samples: BenchmarkSample[];
  cancelled: boolean;
  stopReason?: string;
  rate?: number | null;
  targetDurationMs?: number | null;
  failureThresholdPercent?: number | null;
}

interface BenchmarkReport {
  id: string;
  completedAt: string;
  kind: "local" | "target";
  preset?: ProfileId;
  target?: { method: string; url: string };
  plannedRequests: number;
  concurrency: number;
  durationMs: number;
  samples: BenchmarkSample[];
  cancelled?: boolean;
  mode?: TargetMode;
  stopReason?: string;
  rate?: number;
  targetDurationMs?: number;
  failureThresholdPercent?: number;
}

interface BenchmarkProgress {
  runId: string;
  completed: number;
  failed?: number;
  total: number;
  elapsedMs: number;
  latencyMs: number;
  status: number | null;
  error: string | null;
}

const historyLimit = 20;
const maxSamples = 1000;

function readHistory(): BenchmarkReport[] {
  try {
    const parsed: unknown = readTestingSection<unknown>("benchmarks", []);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) =>
        typeof item?.id === "string" &&
        typeof item.completedAt === "string" &&
        Number.isFinite(item.durationMs) &&
        item.durationMs > 0 &&
        Array.isArray(item.samples) &&
        item.samples.length <= maxSamples &&
        item.samples.every((sample: BenchmarkSample) =>
          sample && Number.isFinite(sample.elapsedMs) && Number.isFinite(sample.latencyMs),
        ),
      )
      .map((item): BenchmarkReport => {
        const rawTargetUrl = item.kind === "target" && item.target && typeof item.target === "object" && typeof item.target.url === "string"
          ? item.target.url
          : undefined;
        const maskedTargetUrl = rawTargetUrl ? maskUrl(rawTargetUrl) : undefined;
        const samples = rawTargetUrl && maskedTargetUrl && maskedTargetUrl !== rawTargetUrl
          ? item.samples.map((sample: BenchmarkSample) => sample.error
            ? { ...sample, error: sample.error.replaceAll(rawTargetUrl, maskedTargetUrl) }
            : sample)
          : item.samples;
        return {
          ...item,
          samples,
          kind: item.kind === "target" ? "target" : "local",
          mode: item.kind === "target" ? (item.mode === "duration" ? "duration" : "count") : undefined,
          ...(item.kind === "target" && item.target && maskedTargetUrl ? { target: { ...item.target, url: maskedTargetUrl } } : {}),
        };
      })
      .filter((item) => item.kind === "target"
        ? Boolean(item.target && typeof item.target.url === "string" && typeof item.target.method === "string")
        : profiles.some(({ id }) => id === item.preset))
      .slice(0, historyLimit);
  } catch {
    return [];
  }
}

function reportTitle(report: BenchmarkReport) {
  if (report.kind === "target" && report.target) return `${report.target.method} ${report.target.url}`;
  return profiles.find(({ id }) => id === report.preset)?.title ?? "本地基准";
}

function reportCountLabel(report: BenchmarkReport) {
  if (report.kind === "target" && report.mode === "duration") return `${report.samples.length} 次`;
  return `${report.samples.length}/${report.plannedRequests} 次`;
}

function stopReasonLabel(report: BenchmarkReport) {
  const reason = report.stopReason ?? (report.cancelled ? "cancelled" : undefined);
  if (reason === "failure-threshold") return "失败率超阈值停止";
  if (reason === "limit") return "达到请求上限";
  if (reason === "cancelled") return "已停止";
  return "";
}

function targetModeLabel(report: BenchmarkReport) {
  if (report.kind !== "target") return "";
  const parts = [report.mode === "duration"
    ? `持续 ${((report.targetDurationMs ?? 0) / 1000).toFixed(0)} s`
    : `${report.plannedRequests} 次`];
  if (report.rate) parts.push(`限速 ${report.rate} 次/秒`);
  if (report.failureThresholdPercent) parts.push(`失败率阈值 ${report.failureThresholdPercent}%`);
  return parts.join(" · ");
}

function summarize(result?: Pick<BenchmarkReport, "samples" | "durationMs">) {
  const samples = result?.samples ?? [];
  const durations = samples.map(({ latencyMs }) => latencyMs).sort((left, right) => left - right);
  const completed = samples.length;
  const succeeded = samples.filter(({ error }) => !error).length;
  const durationMs = result?.durationMs ?? 0;
  const average = completed ? durations.reduce((sum, value) => sum + value, 0) / completed : 0;
  const percentile = (ratio: number) => durations[Math.max(0, Math.ceil(completed * ratio) - 1)] ?? 0;
  return {
    completed,
    succeeded,
    failed: completed - succeeded,
    requestsPerSecond: durationMs > 0 ? completed * 1000 / durationMs : 0,
    successRate: completed ? succeeded * 100 / completed : 0,
    durationMs,
    min: durations[0] ?? 0,
    average,
    p50: percentile(0.5),
    p90: percentile(0.9),
    p95: percentile(0.95),
    p99: percentile(0.99),
    max: durations.at(-1) ?? 0,
  };
}

function chartValues(result?: Pick<BenchmarkReport, "samples" | "durationMs">) {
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

export function BenchmarkWorkspace({ onOpenAssertions, draft, variables }: {
  onOpenAssertions?: () => void;
  draft?: RequestDraft;
  variables?: Environment;
}) {
  const [tab, setTab] = useState<View>("benchmark");
  const [mode, setMode] = useState<Mode>(() => draft?.url.trim() ? "target" : "local");
  const [profile, setProfile] = useState<ProfileId>("light");
  const [targetMode, setTargetMode] = useState<TargetMode>("count");
  const [count, setCount] = useState("20");
  const [durationSeconds, setDurationSeconds] = useState("10");
  const [concurrency, setConcurrency] = useState("2");
  const [rate, setRate] = useState("");
  const [failureThreshold, setFailureThreshold] = useState("");
  const [keepAlive, setKeepAlive] = useState(true);
  const [history, setHistory] = useState(readHistory);
  const historyRef = useRef(history);
  historyRef.current = history;
  const [selected, setSelected] = useState<string>();
  const [latest, setLatest] = useState<BenchmarkReport>();
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<BenchmarkProgress>();
  const [runId, setRunId] = useState<string>();
  const [error, setError] = useState("");
  const unlistenRef = useRef<(() => void) | null>(null);
  const currentProfile = profiles.find(({ id }) => id === profile)!;
  const desktop = isTauri();
  const selectedReport = history.find(({ id }) => id === selected) ?? history[0];
  const targetReady = Boolean(draft?.url.trim());
  const parsedDurationMs = targetMode === "duration" ? Number(durationSeconds) * 1000 : 0;
  const progressRatio = targetMode === "duration"
    ? parsedDurationMs > 0 ? Math.min(100, (progress?.elapsedMs ?? 0) / parsedDurationMs * 100) : 0
    : progress && progress.total ? Math.min(100, progress.completed / progress.total * 100) : 0;

  useEffect(() => () => {
    unlistenRef.current?.();
    unlistenRef.current = null;
  }, []);

  const persistHistory = async (next: BenchmarkReport[]) => {
    historyRef.current = next;
    setHistory(next);
    if (!(await writeTestingSection("benchmarks", next))) toast.error("历史报告无法保存至本机");
  };

  const saveReport = async (report: BenchmarkReport) => {
    const next = [report, ...historyRef.current].slice(0, historyLimit);
    setLatest(report);
    setSelected(report.id);
    await persistHistory(next);
  };

  const removeReport = (id: string) => {
    void persistHistory(historyRef.current.filter((report) => report.id !== id));
    if (selected === id) setSelected(undefined);
    if (latest?.id === id) setLatest(undefined);
  };

  const clearHistory = () => {
    void persistHistory([]);
    setSelected(undefined);
    setLatest(undefined);
  };

  const runLocal = async () => {
    if (running || !desktop) return;
    setRunning(true);
    setError("");
    setProgress(undefined);
    try {
      const result = await invoke<LocalBenchmarkResult>("run_local_benchmark", { preset: profile });
      const report: BenchmarkReport = { ...result, id: crypto.randomUUID(), completedAt: new Date().toISOString(), kind: "local" };
      await saveReport(report);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setRunning(false);
    }
  };

  const runTarget = async () => {
    if (running || !desktop) return;
    if (!draft) {
      setError("当前没有可压测的 API 请求。");
      return;
    }
    let request: HttpRequest;
    try {
      request = mergeCookies(buildRequest(resolveDraft(draft, variables ?? {})), readCookies());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      return;
    }
    let parsedCount = 1;
    let parsedDurationMs: number | null = null;
    if (targetMode === "count") {
      parsedCount = Number(count);
      if (!Number.isInteger(parsedCount) || parsedCount < 1 || parsedCount > 500) {
        setError("总次数应为 1 至 500 的整数。");
        return;
      }
    } else {
      const seconds = Number(durationSeconds);
      if (!Number.isInteger(seconds) || seconds < 1 || seconds > 300) {
        setError("持续时间应为 1 至 300 秒的整数。");
        return;
      }
      parsedDurationMs = seconds * 1000;
    }
    const parsedConcurrency = Number(concurrency);
    if (!Number.isInteger(parsedConcurrency) || parsedConcurrency < 1 || parsedConcurrency > 20) {
      setError("并发数应为 1 至 20 的整数。");
      return;
    }
    let parsedRate: number | null = null;
    if (rate.trim()) {
      parsedRate = Number(rate);
      if (!Number.isInteger(parsedRate) || parsedRate < 1 || parsedRate > 1000) {
        setError("速率限制应为 1 至 1000 次/秒的整数，留空表示不限速。");
        return;
      }
    }
    let parsedThreshold: number | null = null;
    if (failureThreshold.trim()) {
      parsedThreshold = Number(failureThreshold);
      if (!Number.isFinite(parsedThreshold) || parsedThreshold < 1 || parsedThreshold > 100) {
        setError("失败率阈值应为 1 至 100 之间的百分比，留空表示不自动停止。");
        return;
      }
    }
    const id = crypto.randomUUID();
    setRunning(true);
    setError("");
    setProgress(undefined);
    setRunId(id);
    try {
      if (isTauri()) {
        const unlisten = await listen<BenchmarkProgress>("benchmark-progress", (event) => {
          if (event.payload.runId === id) setProgress(event.payload);
        });
        unlistenRef.current = unlisten;
      }
      const result = await invoke<TargetBenchmarkResult>("run_target_benchmark", {
        runId: id,
        request: {
          url: request.url,
          method: request.method,
          headers: request.headers,
          body: request.body ?? null,
          body_base64: request.body_base64 ?? null,
          timeout_ms: request.timeout_ms,
          allow_private: request.allow_private === true,
          count: parsedCount,
          concurrency: parsedConcurrency,
          keep_alive: keepAlive,
          duration_ms: parsedDurationMs,
          rate: parsedRate,
          failure_threshold_percent: parsedThreshold,
        },
      });
      const maskedUrl = maskUrl(result.url);
      const report: BenchmarkReport = {
        id: crypto.randomUUID(),
        completedAt: new Date().toISOString(),
        kind: "target",
        target: { method: result.method, url: maskedUrl },
        plannedRequests: result.plannedRequests,
        concurrency: result.concurrency,
        durationMs: result.durationMs,
        samples: result.samples.map((sample) => sample.error
          ? { ...sample, error: sample.error.replaceAll(result.url, maskedUrl) }
          : sample),
        cancelled: result.cancelled,
        mode: result.targetDurationMs ? "duration" : "count",
        stopReason: result.stopReason,
        rate: result.rate ?? undefined,
        targetDurationMs: result.targetDurationMs ?? undefined,
        failureThresholdPercent: result.failureThresholdPercent ?? undefined,
      };
      await saveReport(report);
      if (result.stopReason === "failure-threshold") toast.warning(`失败率达到阈值，压测已自动停止（已完成 ${result.samples.length} 次）`);
      else if (result.cancelled) toast.info("压测已停止，已保留当前结果");
      else if (result.stopReason === "limit") toast.info("已达到持续时间模式的最大请求数上限");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      unlistenRef.current?.();
      unlistenRef.current = null;
      setRunning(false);
      setProgress(undefined);
      setRunId(undefined);
    }
  };

  const cancelTarget = async () => {
    if (!runId) return;
    try {
      await invoke("cancel_target_benchmark", { runId });
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : String(reason));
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
        <div className="grid min-h-0 flex-1 gap-2 overflow-auto p-3 @min-[680px]:grid-cols-[minmax(220px,32%)_minmax(0,1fr)]">
          <aside className="flex min-h-0 min-w-0 flex-col rounded-xl border border-border p-3">
            <div>
              <div className="mb-3 grid grid-cols-2 gap-1 rounded-lg bg-panel-subtle p-1 text-xs" role="tablist" aria-label="压测对象">
                <button type="button" role="tab" aria-selected={mode === "target"} disabled={running} onClick={() => setMode("target")} className={cn("rounded-md px-2 py-1.5 transition-colors", mode === "target" ? "bg-panel font-semibold text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground")}>当前 API 请求</button>
                <button type="button" role="tab" aria-selected={mode === "local"} disabled={running} onClick={() => setMode("local")} className={cn("rounded-md px-2 py-1.5 transition-colors", mode === "local" ? "bg-panel font-semibold text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground")}>本地基准</button>
              </div>
              {mode === "target" ? (
                <>
                  <h2 className="text-xs font-medium text-muted-foreground">目标请求</h2>
                  <div className="mt-2 rounded-lg border border-border bg-panel-subtle px-2.5 py-2 text-xs">
                    {targetReady && draft ? (
                      <div className="flex min-w-0 items-center gap-2">
                        <MethodLabel method={draft.method} />
                        <span className="min-w-0 flex-1 truncate font-mono text-[11px]" title={draft.url}>{draft.url}</span>
                      </div>
                    ) : <p className="text-muted-foreground">当前 API 请求尚未填写 URL，请先在「API 请求」中填写。</p>}
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
                    <div className="col-span-2 grid grid-cols-2 gap-1 rounded-lg bg-panel-subtle p-1" role="tablist" aria-label="压测模式">
                      <button type="button" role="tab" aria-selected={targetMode === "count"} disabled={running} onClick={() => setTargetMode("count")} className={cn("rounded-md px-2 py-1 transition-colors", targetMode === "count" ? "bg-panel font-semibold text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground")}>按次数</button>
                      <button type="button" role="tab" aria-selected={targetMode === "duration"} disabled={running} onClick={() => setTargetMode("duration")} className={cn("rounded-md px-2 py-1 transition-colors", targetMode === "duration" ? "bg-panel font-semibold text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground")}>按持续时间</button>
                    </div>
                    {targetMode === "count" ? (
                      <label className="grid gap-1.5">总次数
                        <Input type="number" min={1} max={500} aria-label="压测总次数" value={count} disabled={running} onChange={(event) => setCount(event.target.value)} />
                      </label>
                    ) : (
                      <label className="grid gap-1.5">持续时间（秒）
                        <Input type="number" min={1} max={300} aria-label="压测持续时间（秒）" value={durationSeconds} disabled={running} onChange={(event) => setDurationSeconds(event.target.value)} />
                      </label>
                    )}
                    <label className="grid gap-1.5">并发
                      <Input type="number" min={1} max={20} aria-label="压测并发数" value={concurrency} disabled={running} onChange={(event) => setConcurrency(event.target.value)} />
                    </label>
                    <label className="grid gap-1.5">速率限制（次/秒）
                      <Input type="number" min={1} max={1000} placeholder="不限" aria-label="压测速率限制" value={rate} disabled={running} onChange={(event) => setRate(event.target.value)} />
                    </label>
                    <label className="grid gap-1.5">失败率阈值（%）
                      <Input type="number" min={1} max={100} step="any" placeholder="不自动停止" aria-label="失败率阈值" value={failureThreshold} disabled={running} onChange={(event) => setFailureThreshold(event.target.value)} />
                    </label>
                  </div>
                  <label className="mt-3 flex items-center gap-2 text-xs">
                    <input type="checkbox" checked={keepAlive} disabled={running} onChange={(event) => setKeepAlive(event.target.checked)} />
                    复用连接（Keep-Alive）
                  </label>
                  <dl className="mt-3 space-y-2.5 text-xs">
                    <Definition label="方法">{draft?.method ?? "—"}</Definition>
                    <Definition label="单次超时">{draft ? `${draft.timeoutSeconds} s` : "—"}</Definition>
                    <Definition label="运行模式">{targetMode === "duration" ? "按持续时间（最多 1000 次）" : "按次数"}</Definition>
                    <Definition label="成功判定">HTTP 状态码小于 400</Definition>
                  </dl>
                  <p className="mt-4 text-xs leading-5 text-muted-foreground">复用 API 请求页当前请求的 URL、方法、请求头、请求体与授权，并沿用相同的内网地址拦截规则；会携带 Cookie Jar 中的自动 Cookie，压测响应不会写回 Cookie Jar。速率限制按请求开始时间均匀分配；失败率达到阈值时自动停止（至少完成 5 次或全部计划次数后判定）。</p>
                </>
              ) : (
                <>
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
                </>
              )}
            </div>
            <div className="mt-auto pt-4">
              {!desktop && <p className="mb-2 text-xs text-muted-foreground" role="status">请使用桌面应用运行压测。</p>}
              {error && <p className="mb-2 break-words text-xs text-danger" role="alert">{error}</p>}
              {running && mode === "target" && (
                <div className="mb-2 space-y-1 text-xs" role="status">
                  <div className="flex justify-between gap-2">
                    <span>{targetMode === "duration" ? `已用 ${((progress?.elapsedMs ?? 0) / 1000).toFixed(1)}/${durationSeconds} s` : `已完成 ${progress?.completed ?? 0}/${progress?.total ?? count}`}</span>
                    <span className="text-muted-foreground">{progress ? `${progress.latencyMs.toFixed(1)} ms` : "等待响应"}</span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                    <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${progressRatio}%` }} />
                  </div>
                  {progress && progress.completed > 0 && (
                    <div className="flex justify-between gap-2 text-muted-foreground">
                      <span>已完成 {progress.completed} 次</span>
                      <span>失败率 {(((progress.failed ?? 0) / progress.completed) * 100).toFixed(1)}%</span>
                    </div>
                  )}
                </div>
              )}
              <Button
                type="button"
                className="w-full"
                variant="default"
                onClick={() => mode === "target" ? void runTarget() : void runLocal()}
                disabled={!desktop || running || (mode === "target" && !targetReady)}
              >
                {running ? <LoaderCircle className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
                {running ? (mode === "target" ? "正在压测…" : "正在测量…") : (mode === "target" ? "开始接口压测" : "开始本地基准")}
              </Button>
              {running && mode === "target" && (
                <Button type="button" variant="secondary" className="mt-2 w-full" onClick={() => void cancelTarget()}>
                  <Square className="size-3" />停止压测
                </Button>
              )}
            </div>
          </aside>
          <div className="min-h-0 min-w-0 overflow-auto rounded-xl border border-border p-3" aria-busy={running}>
            {running && mode === "target" && progress && (
              <div role="status" className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-border bg-panel-subtle px-3 py-2 text-xs">
                <span className="font-medium">{targetMode === "duration" ? `正在压测 ${(progress.elapsedMs / 1000).toFixed(1)}/${durationSeconds} s` : `正在压测 ${progress.completed}/${progress.total}`}</span>
                <span className="text-muted-foreground">已完成 {progress.completed} 次</span>
                <span className="text-muted-foreground">最新延迟 {progress.latencyMs.toFixed(1)} ms</span>
                {progress.status !== null && <span className="text-muted-foreground">HTTP {progress.status}</span>}
                {(progress.failed ?? 0) > 0 && <span className="text-danger">失败 {progress.failed} 次（{(((progress.failed ?? 0) / Math.max(1, progress.completed)) * 100).toFixed(1)}%）</span>}
                {progress.error && <span className="text-danger">{progress.error}</span>}
              </div>
            )}
            <BenchmarkDashboard report={latest} />
          </div>
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 gap-2 overflow-auto p-3 @min-[680px]:grid-cols-[minmax(220px,32%)_minmax(0,1fr)]">
          <aside className="min-h-0 min-w-0 overflow-auto rounded-xl border border-border">
            <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
              <h2 className="text-xs font-semibold">本机报告</h2>
              {history.length > 0 && <Button variant="ghost" size="sm" onClick={clearHistory}><Trash2 className="size-3.5" />清空</Button>}
            </div>
            {history.length ? (
              <ul className="divide-y divide-border">
                {history.map((report) => (
                  <li key={report.id} className="flex items-center gap-1 pr-2">
                    <button
                      type="button"
                      onClick={() => setSelected(report.id)}
                      aria-current={selectedReport?.id === report.id ? "page" : undefined}
                      className={cn("block min-w-0 flex-1 px-3 py-2.5 text-left text-xs hover:bg-muted/60", selectedReport?.id === report.id && "bg-muted")}
                    >
                      <span className="block truncate font-medium">{reportTitle(report)}{stopReasonLabel(report) ? ` · ${stopReasonLabel(report)}` : ""}</span>
                      <span className="mt-1 block text-muted-foreground">{reportCountLabel(report)} · {formatReportTime(report.completedAt)}</span>
                    </button>
                    <Button variant="ghost" size="icon-sm" aria-label="删除报告" title="删除报告" onClick={() => removeReport(report.id)}><Trash2 className="size-3.5" /></Button>
                  </li>
                ))}
              </ul>
            ) : <p className="p-3 text-xs text-muted-foreground">暂无历史报告</p>}
          </aside>
          <div className="min-h-0 min-w-0 overflow-auto rounded-xl border border-border p-3">
            {selectedReport ? <BenchmarkDashboard report={selectedReport} /> : (
              <div className="flex h-full min-h-28 flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
                <Gauge className="size-6" />运行压测后可查看报告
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
    { label: "P50", value: formatMilliseconds(summary.p50) },
    { label: "P90", value: formatMilliseconds(summary.p90) },
    { label: "P95", value: formatMilliseconds(summary.p95) },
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
          <span className="min-w-0 break-all">
            {reportTitle(report)} · {reportCountLabel(report)} · 并发 {report.concurrency}
            {report.kind === "target" && targetModeLabel(report) ? ` · ${targetModeLabel(report)}` : ""}
            {stopReasonLabel(report) ? ` · ${stopReasonLabel(report)}` : ""}
          </span>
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
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <Button size="sm" onClick={() => void copyReport()} disabled={!report}><Copy className="size-3" />复制报告</Button>
        <Button size="sm" onClick={() => {
          if (report) downloadFile(`ybox-benchmark-${report.id}.csv`, benchmarkCsv(report.samples), "text/csv;charset=utf-8");
        }} disabled={!report}><Download className="size-3" />导出 CSV</Button>
        <Button size="sm" variant="default" onClick={() => {
          if (report) downloadFile(`ybox-benchmark-${report.id}.json`, serialize(), "application/json");
        }} disabled={!report}><Download className="size-3" />导出 JSON</Button>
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
