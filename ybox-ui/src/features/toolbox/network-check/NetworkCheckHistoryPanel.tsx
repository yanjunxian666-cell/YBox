import { useState } from "react";
import { ChevronDown, ChevronRight, Eye, RefreshCw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";
import {
  checkTargetLabel,
  type NetworkCheckHistoryEntry,
} from "./network-check-history";

type MetricId = "ping" | "https" | "icmp";

const metrics = [
  {
    id: "ping" as const,
    label: "Ping",
    unit: "ms",
    color: "#10b7cf",
    value: (entry: NetworkCheckHistoryEntry) => entry.probe.ping.reachable ? entry.probe.ping.latencyMs : null,
  },
  {
    id: "https" as const,
    label: "HTTPS",
    unit: "ms",
    color: "#8973e8",
    value: (entry: NetworkCheckHistoryEntry) => entry.probe.https.reachable ? entry.probe.https.latencyMs : null,
  },
  {
    id: "icmp" as const,
    label: "ICMP",
    unit: "ms",
    color: "#f59e0b",
    value: (entry: NetworkCheckHistoryEntry) => entry.probe.icmp.available && entry.probe.icmp.received > 0 ? entry.probe.icmp.avgMs : null,
  },
];

function TrendChart({ entries, metric }: { entries: NetworkCheckHistoryEntry[]; metric: (typeof metrics)[number] }) {
  const points = [...entries]
    .reverse()
    .map((entry) => ({ entry, value: metric.value(entry) }))
    .filter((item): item is { entry: NetworkCheckHistoryEntry; value: number } => item.value != null)
    .slice(-12);
  if (points.length === 0) {
    return (
      <p className="rounded-xl border border-dashed border-border bg-panel px-3 py-6 text-center text-[11px] text-muted-foreground">
        暂无可绘制的{metric.label}数据
      </p>
    );
  }
  const values = points.map((item) => item.value);
  const min = Math.min(...values, 0);
  const max = Math.max(...values, 1);
  const width = 360;
  const height = 96;
  const padding = 8;
  const x = (index: number) =>
    points.length === 1 ? width / 2 : padding + (index * (width - padding * 2)) / (points.length - 1);
  const y = (value: number) => height - padding - ((value - min) / (max - min || 1)) * (height - padding * 2);
  const coords = values.map((value, index) => `${x(index)},${y(value)}`).join(" ");
  return (
    <div>
      <svg role="img" aria-label={`${metric.label}检测趋势图`} viewBox={`0 0 ${width} ${height}`} className="h-24 w-full">
        <line x1={padding} y1={height - padding} x2={width - padding} y2={height - padding} stroke="currentColor" className="text-border" />
        {points.length > 1 && (
          <polyline fill="none" stroke={metric.color} strokeWidth="2" strokeLinejoin="round" points={coords} />
        )}
        {points.map((item, index) => (
          <circle key={item.entry.id} cx={x(index)} cy={y(values[index])} r="3" fill={metric.color}>
            <title>{`${new Date(item.entry.at).toLocaleTimeString("zh-CN", { hour12: false })} ${values[index].toFixed(2)} ${metric.unit}`}</title>
          </circle>
        ))}
      </svg>
      <div className="flex justify-between text-[10px] text-muted-foreground">
        <span>最早</span>
        <span>最新 {values.at(-1)?.toFixed(2) ?? "—"} {metric.unit}</span>
      </div>
    </div>
  );
}

function statusSummary(entry: NetworkCheckHistoryEntry) {
  const { probe } = entry;
  if (!probe.dns.resolved && !probe.dns.skipped) return { text: "DNS 解析失败", tone: "text-danger" };
  const https = probe.https;
  if (https.skipped) return { text: "HTTPS 已跳过", tone: "text-muted-foreground" };
  if (!https.reachable) {
    const httpReachable = probe.http.reachable;
    return httpReachable
      ? { text: `HTTP ${probe.http.status ?? "可达"} · HTTPS 不可达`, tone: "text-warning" }
      : { text: "不可达", tone: "text-danger" };
  }
  const status = https.status;
  if (status != null && status >= 500) return { text: `HTTPS ${status}`, tone: "text-danger" };
  if (status != null && status >= 400) return { text: `HTTPS ${status}`, tone: "text-warning" };
  if (probe.https.tls?.verifyOk === false) return { text: `HTTPS ${status ?? "可达"} · 证书异常`, tone: "text-warning" };
  if (entry.diagnosis) return { text: `HTTPS ${status ?? "可达"} · 需关注`, tone: "text-warning" };
  return { text: `HTTPS ${status ?? "可达"}`, tone: "text-success" };
}

export function NetworkCheckHistoryPanel({
  entries,
  onView,
  onRetest,
  onRemove,
  onClear,
  collapsed = false,
  onToggleCollapse,
}: {
  entries: NetworkCheckHistoryEntry[];
  onView: (entry: NetworkCheckHistoryEntry) => void;
  onRetest: (entry: NetworkCheckHistoryEntry) => void;
  onRemove: (id: string) => void;
  onClear: () => void;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}) {
  const [metricId, setMetricId] = useState<MetricId>("ping");
  const [confirmClear, setConfirmClear] = useState(false);
  const metric = metrics.find((item) => item.id === metricId) ?? metrics[0];
  const average = (pick: (entry: NetworkCheckHistoryEntry) => number | null) => {
    const values = entries.map(pick).filter((value): value is number => value != null);
    return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
  };
  const avgPing = average((entry) => (entry.probe.ping.reachable ? entry.probe.ping.latencyMs : null));
  const avgHttps = average((entry) => (entry.probe.https.reachable ? entry.probe.https.latencyMs : null));
  const warningCount = entries.filter((entry) => entry.diagnosis || entry.probe.https.tls?.verifyOk === false).length;

  return (
    <section id="network-check-history" aria-label="检测历史" className="space-y-3 rounded-2xl border border-border bg-panel p-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-auto">
          <h2 className="text-[13px] font-semibold">检测历史</h2>
          <p className="mt-0.5 text-[11px] text-muted-foreground">最近 {entries.length} 次网络检测保存在本机，最多保留 20 条，可查看完整结果与延迟趋势。</p>
        </div>
        {onToggleCollapse && (
          <button
            type="button"
            aria-label={`${collapsed ? "展开" : "折叠"}检测历史`}
            onClick={onToggleCollapse}
            className="grid size-7 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            {collapsed ? <ChevronRight className="size-4" /> : <ChevronDown className="size-4" />}
          </button>
        )}
        {confirmClear ? (
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] text-danger">确认清空？</span>
            <Button size="sm" variant="danger" onClick={() => { onClear(); setConfirmClear(false); }}>确认</Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirmClear(false)}>取消</Button>
          </div>
        ) : (
          <Button variant="ghost" size="sm" disabled={!entries.length} onClick={() => setConfirmClear(true)}>
            <Trash2 className="size-3.5" />清空检测历史
          </Button>
        )}
      </div>
      {!collapsed && (!entries.length ? (
        <p className="rounded-xl border border-dashed border-border bg-panel-subtle px-4 py-6 text-center text-[11px] text-muted-foreground">
          暂无检测历史，完成一次网络检测后会自动记录在这里。
        </p>
      ) : (
        <>
          <div className="grid gap-2 @min-[640px]:grid-cols-4">
            <div className="rounded-xl border border-border bg-panel-subtle px-3 py-2">
              <p className="text-[11px] text-muted-foreground">检测次数</p>
              <p className="mt-0.5 text-sm font-semibold tabular-nums">{entries.length}</p>
            </div>
            <div className="rounded-xl border border-border bg-panel-subtle px-3 py-2">
              <p className="text-[11px] text-muted-foreground">平均 Ping</p>
              <p className="mt-0.5 text-sm font-semibold tabular-nums">{avgPing != null ? `${avgPing.toFixed(2)} ms` : "—"}</p>
            </div>
            <div className="rounded-xl border border-border bg-panel-subtle px-3 py-2">
              <p className="text-[11px] text-muted-foreground">平均 HTTPS</p>
              <p className="mt-0.5 text-sm font-semibold tabular-nums">{avgHttps != null ? `${avgHttps.toFixed(2)} ms` : "—"}</p>
            </div>
            <div className="rounded-xl border border-border bg-panel-subtle px-3 py-2">
              <p className="text-[11px] text-muted-foreground">需关注</p>
              <p className={cn("mt-0.5 text-sm font-semibold tabular-nums", warningCount > 0 && "text-warning")}>{warningCount}</p>
            </div>
          </div>
          <div className="rounded-xl border border-border bg-panel-subtle p-3">
            <div className="mb-2 flex flex-wrap items-center gap-1.5">
              <span className="mr-auto text-[11px] font-medium text-muted-foreground">趋势</span>
              {metrics.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-label={`${item.label}趋势`}
                  aria-pressed={metricId === item.id}
                  onClick={() => setMetricId(item.id)}
                  className={cn(
                    "rounded-md px-2 py-1 text-[11px] transition-colors",
                    metricId === item.id ? "bg-panel font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <TrendChart entries={entries} metric={metric} />
          </div>
          <div className="space-y-1.5">
            {entries.map((entry) => {
              const time = new Date(entry.at).toLocaleString("zh-CN", { hour12: false });
              const label = checkTargetLabel(entry.probe);
              const summary = statusSummary(entry);
              return (
                <div key={entry.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-border bg-panel-subtle px-3 py-2 text-[11px]">
                  <span className="text-muted-foreground">{time}</span>
                  <span className="font-mono break-all">{label}</span>
                  <span className={summary.tone}>{summary.text}</span>
                  {entry.probe.ping.reachable && entry.probe.ping.latencyMs != null && (
                    <span className="tabular-nums text-muted-foreground">Ping {entry.probe.ping.latencyMs.toFixed(2)} ms</span>
                  )}
                  {entry.probe.https.reachable && entry.probe.https.latencyMs != null && (
                    <span className="tabular-nums text-muted-foreground">HTTPS {entry.probe.https.latencyMs.toFixed(2)} ms</span>
                  )}
                  <div className="ml-auto flex items-center gap-1">
                    <button
                      type="button"
                      aria-label={`查看 ${label} ${time}`}
                      title="查看完整结果"
                      onClick={() => onView(entry)}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      <Eye className="size-3.5" />查看
                    </button>
                    <button
                      type="button"
                      aria-label={`重测 ${label} ${time}`}
                      title="重新检测"
                      onClick={() => onRetest(entry)}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      <RefreshCw className="size-3.5" />重测
                    </button>
                    <button
                      type="button"
                      aria-label={`删除 ${label} ${time} 的检测记录`}
                      title="删除记录"
                      onClick={() => onRemove(entry.id)}
                      className="grid size-6 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-danger"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      ))}
    </section>
  );
}
