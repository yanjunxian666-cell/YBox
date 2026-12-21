import { useEffect, useMemo, useRef, useState } from "react";
import { Copy, Download, Pause, Play, RefreshCw, Search } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input, Select } from "@/components/ui/Input";
import { cn, downloadFile } from "@/lib/utils";
import { dockerApi } from "./docker-api";
import { copyText, errorText } from "./utils";

type LogStatus = "connecting" | "streaming" | "finished" | "error";

export function ContainerLogs({
  containerId,
  containerName,
  active = true,
}: {
  containerId: string;
  containerName: string;
  active?: boolean;
}) {
  const [logText, setLogText] = useState("");
  const [tail, setTail] = useState(200);
  const [paused, setPaused] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const [keyword, setKeyword] = useState("");
  const [onlyMatches, setOnlyMatches] = useState(false);
  const [status, setStatus] = useState<LogStatus>("connecting");
  const [error, setError] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const pausedRef = useRef(false);
  const viewRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  useEffect(() => {
    if (!active || !containerId) return;
    let cancelled = false;
    let sessionId = "";
    let timer = 0;
    setLogText("");
    setError(null);
    setTruncated(false);
    setPaused(false);
    pausedRef.current = false;
    setStatus("connecting");
    const run = async () => {
      try {
        sessionId = await dockerApi.startLogs(containerId, tail);
        if (cancelled) {
          void dockerApi.stopLogs(sessionId).catch(() => undefined);
          return;
        }
        setStatus("streaming");
        const loop = async (): Promise<void> => {
          if (cancelled) return;
          if (pausedRef.current) {
            timer = window.setTimeout(() => void loop(), 120);
            return;
          }
          try {
            const chunk = await dockerApi.readLogs(sessionId);
            if (cancelled) return;
            if (chunk.text) setLogText((previous) => (previous + chunk.text).slice(-250_000));
            if (chunk.truncated) setTruncated(true);
            if (chunk.error) setError(chunk.error);
            if (chunk.finished && !chunk.text) {
              setStatus("finished");
              return;
            }
            // The backend long-polls up to one second, so an empty chunk is a heartbeat;
            // yield briefly before polling again to avoid busy loops with mocked backends.
            timer = window.setTimeout(() => void loop(), chunk.text ? 0 : 120);
          } catch (reason) {
            if (!cancelled) {
              setStatus("error");
              setError(errorText(reason));
            }
          }
        };
        await loop();
      } catch (reason) {
        if (!cancelled) {
          setStatus("error");
          setError(errorText(reason));
        }
      }
    };
    void run();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (sessionId) void dockerApi.stopLogs(sessionId).catch(() => undefined);
    };
  }, [active, containerId, tail, attempt]);

  const normalizedKeyword = keyword.trim().toLowerCase();
  const { lines, matchCount, hiddenCount } = useMemo(() => {
    const all = logText ? logText.replace(/\n$/, "").split("\n") : [];
    const matched = normalizedKeyword ? all.filter((line) => line.toLowerCase().includes(normalizedKeyword)) : all;
    const shown = onlyMatches && normalizedKeyword ? matched : all;
    const limited = shown.length > 3000 ? shown.slice(-3000) : shown;
    return { lines: limited, matchCount: normalizedKeyword ? matched.length : 0, hiddenCount: Math.max(0, shown.length - limited.length) };
  }, [logText, normalizedKeyword, onlyMatches]);

  useEffect(() => {
    if (!autoScroll || paused) return;
    const element = viewRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [logText, autoScroll, paused, onlyMatches, keyword]);

  const statusText = status === "connecting"
    ? "正在连接日志流…"
    : status === "streaming"
      ? paused ? "日志已暂停" : "实时读取中"
      : status === "finished"
        ? "日志流已结束"
        : "读取日志失败";
  const tone = status === "error"
    ? "bg-danger"
    : status === "finished" ? "bg-muted-foreground/50" : paused ? "bg-warning" : "bg-success";
  const safeName = containerName || containerId.slice(0, 12);

  return (
    <div className="flex min-h-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          行数
          <Select
            aria-label="日志行数"
            value={tail}
            onChange={(event) => setTail(Number(event.target.value))}
            className="h-8 text-xs"
          >
            <option value={200}>200 行</option>
            <option value={500}>500 行</option>
            <option value={1000}>1000 行</option>
          </Select>
        </label>
        <div className="relative min-w-44 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            aria-label="搜索日志"
            placeholder="搜索日志内容"
            className="h-8 pl-8 text-xs"
          />
        </div>
        <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <input
            type="checkbox"
            checked={onlyMatches}
            onChange={(event) => setOnlyMatches(event.target.checked)}
            disabled={!normalizedKeyword}
            className="size-3.5 accent-primary"
          />
          仅显示匹配{normalizedKeyword ? `（${matchCount}）` : ""}
        </label>
        <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <input
            type="checkbox"
            checked={autoScroll}
            onChange={(event) => setAutoScroll(event.target.checked)}
            className="size-3.5 accent-primary"
          />
          自动滚动
        </label>
        <Button size="sm" variant="secondary" onClick={() => setPaused((value) => !value)}>
          {paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
          {paused ? "继续" : "暂停"}
        </Button>
        <Button size="sm" variant="ghost" disabled={!logText} onClick={() => copyText(logText, "已复制容器日志")}>
          <Copy className="size-3.5" />复制日志
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={!logText}
          onClick={() => downloadFile(`${safeName}-logs.log`, logText, "text/plain;charset=utf-8")}
        >
          <Download className="size-3.5" />导出日志
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setAttempt((value) => value + 1)}>
          <RefreshCw className="size-3.5" />重新读取
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
        <span role="status" className="inline-flex items-center gap-1.5">
          <span aria-hidden className={cn("size-1.5 rounded-full", tone)} />
          {statusText}
        </span>
        {truncated && <span className="text-warning">日志过长，仅保留最近部分</span>}
        {hiddenCount > 0 && <span>仅显示最近 3000 行，已隐藏较早的 {hiddenCount} 行</span>}
      </div>
      {error && (
        <p role="alert" className="rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-xs break-all text-danger">
          {status === "finished" ? error : `读取日志失败：${error}`}
        </p>
      )}
      <div
        ref={viewRef}
        role="log"
        aria-label="容器日志内容"
        className="max-h-[420px] min-h-40 overflow-auto rounded-lg border border-border bg-panel-subtle p-3 font-mono text-[11px] leading-5 break-all whitespace-pre-wrap"
      >
        {lines.length > 0 ? lines.map((line, index) => {
          const matched = Boolean(normalizedKeyword) && line.toLowerCase().includes(normalizedKeyword);
          return (
            <div key={index} className={cn("rounded-xs [content-visibility:auto]", matched && "bg-warning-soft/70")}>
              {line || "\u00a0"}
            </div>
          );
        }) : (
          <span className="text-muted-foreground">
            {status === "connecting" ? "正在读取日志…" : status === "error" ? "无法读取日志" : "没有日志"}
          </span>
        )}
      </div>
    </div>
  );
}
