import { useState } from "react";
import { ChevronDown, ChevronRight, Download, Trash2 } from "lucide-react";
import { routes } from "./speed-analysis";
import { Select } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";
import {
  downloadTextFile,
  speedReportsToCsv,
  speedReportsToJson,
  type SpeedTestReport,
} from "./speed-test-history";

type MetricId = "download" | "upload" | "latency" | "jitter";

const metrics = [
  { id: "download" as const, label: "下载", unit: "Mbps", color: "#10b7cf", value: (report: SpeedTestReport) => report.downloadMbps },
  { id: "upload" as const, label: "上传", unit: "Mbps", color: "#8973e8", value: (report: SpeedTestReport) => report.uploadMbps },
  { id: "jitter" as const, label: "抖动", unit: "ms", color: "#e67848", value: (report: SpeedTestReport) => report.jitterMs },
  { id: "latency" as const, label: "延迟", unit: "ms", color: "#f59e0b", value: (report: SpeedTestReport) => report.latencyMs },
];

function TrendChart({ reports, metric }: { reports: SpeedTestReport[]; metric: (typeof metrics)[number] }) {
  const points = [...reports].reverse().slice(-12);
  const values = points.map(metric.value);
  const min = Math.min(...values, 0);
  const max = Math.max(...values, 1);
  const width = 360;
  const height = 96;
  const padding = 8;
  const x = (index: number) => points.length === 1 ? width / 2 : padding + (index * (width - padding * 2)) / (points.length - 1);
  const y = (value: number) => height - padding - ((value - min) / (max - min || 1)) * (height - padding * 2);
  const coords = values.map((value, index) => `${x(index)},${y(value)}`).join(" ");
  return (
    <div>
      <svg role="img" aria-label={`${metric.label}趋势图`} viewBox={`0 0 ${width} ${height}`} className="h-24 w-full">
        <line x1={padding} y1={height - padding} x2={width - padding} y2={height - padding} stroke="currentColor" className="text-border" />
        {points.length > 1 && <polyline fill="none" stroke={metric.color} strokeWidth="2" strokeLinejoin="round" points={coords} />}
        {points.map((report, index) => (
          <circle key={report.id} cx={x(index)} cy={y(values[index])} r="3" fill={metric.color}>
            <title>{`${new Date(report.finishedAt).toLocaleTimeString("zh-CN", { hour12: false })} ${values[index].toFixed(2)} ${metric.unit}`}</title>
          </circle>
        ))}
      </svg>
      <div className="flex justify-between text-[10px] text-muted-foreground">
        <span>最近 {points.length} 次 · 最早</span>
        <span>最新 {values.at(-1)?.toFixed(2) ?? "—"} {metric.unit}</span>
      </div>
    </div>
  );
}

export function SpeedHistoryPanel({ reports: all, onRemove, onClear, collapsed = false, onToggleCollapse }: {
  reports: SpeedTestReport[];
  onRemove: (id: string) => void;
  onClear: () => void;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}) {
  const [filter, setFilter] = useState("");
  const [days, setDays] = useState(0);
  const since = days ? Date.now() - days*86400000 : 0;
  const reports = all.filter(r => r.finishedAt >= since && (!filter || r.node === filter || (r.lite ? "lite" : "standard") === filter));
  const [metricId, setMetricId] = useState<MetricId>("download");
  const [confirmClear, setConfirmClear] = useState(false);
  const metric = metrics.find((item) => item.id === metricId) ?? metrics[0];
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  const average = (pick: (report: SpeedTestReport) => number) =>
    reports.length ? reports.reduce((sum, report) => sum + pick(report), 0) / reports.length : 0;
  const stats = [
    { label: "平均下载", value: `${average((report) => report.downloadMbps).toFixed(2)} Mbps` },
    { label: "平均上传", value: `${average((report) => report.uploadMbps).toFixed(2)} Mbps` },
    { label: "平均延迟", value: `${average((report) => report.latencyMs).toFixed(2)} ms` },
    { label: "最佳下载", value: `${Math.max(0, ...reports.map((report) => report.downloadMbps)).toFixed(2)} Mbps` },
  ];

  return (
    <section id="speed-test-history" aria-label="测速历史" className="space-y-3 rounded-2xl border border-border bg-panel p-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-auto">
          <h2 className="text-[13px] font-semibold">测速历史</h2>
          <p className="mt-0.5 text-[11px] text-muted-foreground">已选 {reports.length} / {all.length} 条 · 统计和导出跟随筛选 · 本机最多保留 20 条</p>
        </div>
        <Select aria-label="筛选测速历史" className="h-7 w-28 text-xs" value={filter} onChange={e => { setFilter(e.target.value); setConfirmClear(false); }}>
          <option value="">所有记录</option>
          {Object.entries(routes).filter(([key])=>key!=="auto").map(([key,label]) => <option value={key} key={key}>{label}</option>)}
          <option value="standard">标准模式</option>
          <option value="lite">省流量模式</option>
        </Select>
        <Select aria-label="测速历史时间范围" className="h-7 w-28 text-xs" value={days} onChange={e => { setDays(Number(e.target.value)); setConfirmClear(false); }}>
          <option value={0}>全部时间</option>
          <option value={1}>近 24 小时</option>
          <option value={7}>近 7 天</option>
          <option value={30}>近 30 天</option>
        </Select>
        {onToggleCollapse && (
          <button
            type="button"
            aria-label={`${collapsed ? "展开" : "折叠"}测速历史`}
            onClick={onToggleCollapse}
            className="grid size-7 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            {collapsed ? <ChevronRight className="size-4" /> : <ChevronDown className="size-4" />}
          </button>
        )}
        <Button
          variant="ghost"
          size="sm"
          disabled={!reports.length}
          onClick={() => downloadTextFile(`ybox-speed-test-${stamp}.json`, speedReportsToJson(reports), "application/json")}
        >
          <Download className="size-3.5" />导出 JSON
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={!reports.length}
          onClick={() => downloadTextFile(`ybox-speed-test-${stamp}.csv`, speedReportsToCsv(reports), "text/csv;charset=utf-8")}
        >
          <Download className="size-3.5" />导出 CSV
        </Button>
        {!filter && !days && (confirmClear ? (
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] text-danger">确认清空？</span>
            <Button size="sm" variant="danger" onClick={() => { onClear(); setConfirmClear(false); }}>确认</Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirmClear(false)}>取消</Button>
          </div>
        ) : (
          <Button variant="ghost" size="sm" disabled={!reports.length} onClick={() => setConfirmClear(true)}>
            <Trash2 className="size-3.5" />清空历史
          </Button>
        ))}
      </div>
      {!collapsed && (!reports.length ? (
        <p className="rounded-xl border border-dashed border-border bg-panel-subtle px-4 py-6 text-center text-[11px] text-muted-foreground">
          {filter || days ? "当前筛选没有记录" : "暂无测速历史，完成一次网页测速后会自动记录在这里。"}
        </p>
      ) : (
        <>
          <div className="grid gap-2 @min-[640px]:grid-cols-4">
            {stats.map((item) => (
              <div key={item.label} className="rounded-xl border border-border bg-panel-subtle px-3 py-2">
                <p className="text-[11px] text-muted-foreground">{item.label}</p>
                <p className="mt-0.5 text-sm font-semibold tabular-nums">{item.value}</p>
              </div>
            ))}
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
            <TrendChart reports={reports} metric={metric} />
          </div>
          <div className="space-y-1.5">
            {reports.map((report) => {
              const time = new Date(report.finishedAt).toLocaleString("zh-CN", { hour12: false });
              return (
                <div key={report.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border border-border bg-panel-subtle px-3 py-2 text-[11px]">
                  <span className="text-muted-foreground">{time}</span>
                  <span className="rounded bg-muted px-1.5 py-0.5">{routes[report.node]}</span>
                  <span className="rounded bg-muted px-1.5 py-0.5">{report.lite ? "省流量" : "标准"}</span>
                  <span className="tabular-nums">下载 {report.downloadMbps.toFixed(2)} Mbps</span>
                  <span className="tabular-nums">上传 {report.uploadMbps.toFixed(2)} Mbps</span>
                  <span className="tabular-nums">HTTP {report.latencyMs.toFixed(2)} ms</span>
                  {report.p95Ms!=null&&<span>P95 {report.p95Ms.toFixed(2)} ms</span>}
                  {report.transport && <span>{{proxy:"系统代理",system:"系统路由",mixed:"分流"}[report.transport]}</span>}
                  {report.rounds === 3 && <span>三轮中位数</span>}
                  {report.family && report.family !== "auto" && <span>IP{report.family}</span>}
                  {report.downloadLoaded != null && report.uploadLoaded != null && <span>负载延迟 ↓ {report.downloadLoaded.toFixed(2)} / ↑ {report.uploadLoaded.toFixed(2)} ms</span>}
                  {report.interfaceIndex != null && <span>网卡 #{report.interfaceIndex}</span>}
                  {report.downloadPeak != null && report.uploadPeak != null && <span className="text-muted-foreground">峰值 ↓ {report.downloadPeak.toFixed(2)} / ↑ {report.uploadPeak.toFixed(2)} Mbps</span>}
                  {report.retried&&<span className="text-warning">分段重试</span>}
                  <span className="tabular-nums">Jitter {report.jitterMs.toFixed(2)} ms</span>
                  <button
                    type="button"
                    aria-label={`删除 ${time} 的测速记录`}
                    title="删除记录"
                    onClick={() => onRemove(report.id)}
                    className="ml-auto grid size-6 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-danger"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        </>
      ))}
    </section>
  );
}
