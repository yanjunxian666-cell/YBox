import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LoaderCircle, RefreshCw, Search, X } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { portToolsApi, type ListeningPort } from "./port-tools-api";

const commonPorts = [3000, 5173, 5174, 8080, 8000, 3306, 6379, 9000];

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function PortTool() {
  const [ports, setPorts] = useState<ListeningPort[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [pending, setPending] = useState<ListeningPort | null>(null);
  const [killing, setKilling] = useState<number | null>(null);
  const requestId = useRef(0);

  const load = useCallback(async () => {
    const request = ++requestId.current;
    setLoading(true);
    setError("");
    try {
      const next = await portToolsApi.list();
      if (request === requestId.current) setPorts(next);
    } catch (reason) {
      if (request === requestId.current) setError(errorMessage(reason));
    } finally {
      if (request === requestId.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => {
      requestId.current += 1;
    };
  }, [load]);

  const normalizedQuery = query.trim();
  const filtered = useMemo(() => {
    const needle = normalizedQuery.replace(/^:/, "").toLowerCase();
    if (!needle) return ports;
    return ports.filter((item) =>
      String(item.port).includes(needle)
      || item.process_name.toLowerCase().includes(needle)
      || String(item.pid).includes(needle)
      || item.local_address.toLowerCase().includes(needle),
    );
  }, [normalizedQuery, ports]);

  const refreshing = loading && ports.length > 0;

  const clearQuery = () => setQuery("");
  const toggleCommonPort = (port: number) => {
    setQuery((current) => (current.trim() === String(port) ? "" : String(port)));
  };

  const confirmKill = async () => {
    if (!pending) return;
    setKilling(pending.pid);
    try {
      await portToolsApi.kill(pending.pid);
      toast.success(`已结束进程 ${pending.process_name}（PID ${pending.pid}）`);
      setPending(null);
      await load();
    } catch (reason) {
      toast.error("结束进程失败", { description: errorMessage(reason) });
      await load();
    } finally {
      setKilling(null);
    }
  };

  return (
    <div className="h-full min-h-0 overflow-y-auto bg-background">
      <div className="mx-auto w-full max-w-[1120px] space-y-5 px-5 py-6 sm:px-7">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-xl font-semibold tracking-tight">清除端口</h2>
            <p className="mt-1.5 text-xs text-muted-foreground">
              快速查询本机端口占用进程，一键结束残留服务，解决「Address already in use」冲突。
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />刷新
          </Button>
        </div>

        <div className="space-y-3 rounded-2xl border border-border bg-panel p-5 shadow-xs">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && query) {
                  event.preventDefault();
                  clearQuery();
                }
              }}
              aria-label="搜索端口或进程"
              placeholder="输入端口号（如 8080）或进程名（如 node、java、nginx），输入即筛选"
              className="h-9 pr-9 pl-9"
            />
            {query && (
              <button
                type="button"
                onClick={clearQuery}
                aria-label="清空搜索"
                title="清空搜索（Esc）"
                className="absolute top-1/2 right-2 flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
            <span>常用端口：</span>
            {commonPorts.map((port) => {
              const active = normalizedQuery === String(port);
              return (
                <button
                  key={port}
                  type="button"
                  aria-pressed={active}
                  onClick={() => toggleCommonPort(port)}
                  className={cn(
                    "rounded-lg border px-2.5 py-1 font-mono text-caption transition-colors",
                    active
                      ? "border-foreground bg-foreground text-background"
                      : "border-border bg-panel text-foreground hover:border-border-strong hover:bg-muted/60",
                  )}
                >
                  {port}
                </button>
              );
            })}
          </div>
        </div>

        {error && (
          <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-danger/25 bg-danger-soft px-4 py-3 text-xs text-danger">
            <span className="break-all">{error}</span>
            <Button size="sm" variant="secondary" onClick={() => void load()} disabled={loading}>重试</Button>
          </div>
        )}

        <div className="overflow-hidden rounded-2xl border border-border bg-panel shadow-xs">
          <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-3">
            <div className="flex items-center gap-2 text-xs">
              <span className="font-medium">监听端口</span>
              <span className="rounded-md bg-muted px-1.5 py-0.5 text-micro tabular-nums text-muted-foreground" aria-live="polite">
                {loading && !ports.length
                  ? "读取中…"
                  : normalizedQuery
                    ? `匹配 ${filtered.length} / ${ports.length} 个`
                    : `共 ${ports.length} 个`}
              </span>
            </div>
            {refreshing && (
              <span className="inline-flex items-center gap-1.5 text-caption text-muted-foreground">
                <LoaderCircle className="size-3.5 animate-spin" />正在刷新…
              </span>
            )}
          </div>
          <div
            className={cn("overflow-x-auto transition-opacity", refreshing && "pointer-events-none opacity-60")}
            aria-busy={loading}
          >
            <table className="w-full min-w-[720px] text-left text-xs">
              <thead className="bg-panel-subtle text-caption text-muted-foreground">
                <tr>
                  <th className="px-5 py-3 font-medium">端口</th>
                  <th className="px-5 py-3 font-medium">进程名</th>
                  <th className="px-5 py-3 font-medium">PID</th>
                  <th className="px-5 py-3 font-medium">本地地址</th>
                  <th className="px-5 py-3 font-medium">状态</th>
                  <th className="px-5 py-3 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody>
                {loading && !ports.length ? (
                  <tr>
                    <td colSpan={6} className="px-5 py-12 text-center text-muted-foreground">
                      <span className="inline-flex items-center gap-2"><LoaderCircle className="size-4 animate-spin" />正在读取监听端口…</span>
                    </td>
                  </tr>
                ) : filtered.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-5 py-12 text-center text-muted-foreground">
                      {error && !ports.length ? (
                        "读取失败，未能获取监听端口"
                      ) : !ports.length ? (
                        "未发现监听中的 TCP 端口"
                      ) : (
                        <span className="inline-flex flex-col items-center gap-2.5">
                          <span>未找到与「{normalizedQuery}」匹配的端口占用</span>
                          <button
                            type="button"
                            onClick={clearQuery}
                            className="rounded-lg border border-border px-2.5 py-1 text-caption text-foreground transition-colors hover:border-border-strong hover:bg-muted/60"
                          >
                            清除筛选
                          </button>
                        </span>
                      )}
                    </td>
                  </tr>
                ) : (
                  filtered.map((item) => {
                    const protectedProcess = item.pid <= 4;
                    const busy = killing === item.pid;
                    return (
                      <tr key={`${item.protocol}:${item.local_address}:${item.pid}`} className="border-t border-border hover:bg-muted/25">
                        <td className="px-5 py-3 font-mono font-semibold tabular-nums">:{item.port}</td>
                        <td className="px-5 py-3">{item.process_name}</td>
                        <td className="px-5 py-3 font-mono tabular-nums text-muted-foreground">{item.pid}</td>
                        <td className="px-5 py-3 font-mono text-muted-foreground">{item.local_address}</td>
                        <td className="px-5 py-3">
                          <span className="inline-flex rounded-md bg-muted px-2 py-0.5 text-micro font-medium text-muted-foreground">
                            {item.state}
                          </span>
                        </td>
                        <td className="px-5 py-3 text-right">
                          <button
                            type="button"
                            disabled={protectedProcess || busy}
                            aria-label={`结束进程 ${item.process_name}（PID ${item.pid}）`}
                            title={protectedProcess ? "系统进程不可结束" : `结束 ${item.process_name}（PID ${item.pid}）`}
                            onClick={() => setPending(item)}
                            className="inline-flex h-7 items-center gap-1 rounded-lg border border-danger/30 px-2.5 text-caption font-medium text-danger transition-colors hover:border-danger/50 hover:bg-danger-soft disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            {busy && <LoaderCircle className="size-3 animate-spin" />}
                            结束进程
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <Modal
        open={Boolean(pending)}
        className="max-w-md"
        title="结束进程"
        description="结束进程后该端口上的服务会立即停止，未保存的数据可能丢失。"
        onOpenChange={(open) => {
          if (!open && killing === null) setPending(null);
        }}
        footer={
          <>
            <Button disabled={killing !== null} onClick={() => setPending(null)}>取消</Button>
            <Button variant="danger" disabled={killing !== null} onClick={() => void confirmKill()}>
              {killing !== null ? "正在结束…" : "结束进程"}
            </Button>
          </>
        }
      >
        {pending && (
          <div className="space-y-3">
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 rounded-lg border border-border bg-panel-subtle px-3.5 py-3 text-xs">
              <dt className="text-muted-foreground">进程名</dt>
              <dd className="font-medium">{pending.process_name}</dd>
              <dt className="text-muted-foreground">PID</dt>
              <dd className="font-mono">{pending.pid}</dd>
              <dt className="text-muted-foreground">端口</dt>
              <dd className="font-mono">:{pending.port}</dd>
              <dt className="text-muted-foreground">本地地址</dt>
              <dd className="break-all font-mono">{pending.local_address}</dd>
            </dl>
            {ports.filter((item) => item.pid === pending.pid).length > 1 && (
              <p className="text-xs leading-5 text-muted-foreground">
                该进程还在监听{ports.filter((item) => item.pid === pending.pid && item.port !== pending.port).map((item) => `:${item.port}`).join("、")}，结束后这些端口会一起释放。
              </p>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
