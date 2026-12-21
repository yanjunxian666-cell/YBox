import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { SpeedOptionsPanel, SpeedAnalysis } from "./SpeedOptionsPanel";
import { downloadLimit, routeTitle } from "./speed-analysis";
import { useSpeedTest } from "./useSpeedTest";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Activity,
  Download,
  ExternalLink,
  Gauge,
  Globe,
  LoaderCircle,
  Map,
  MapPin,
  Network,
  Plus,
  RefreshCw,
  Search,
  Square,
  Star,
  Terminal,
  Timer,
  Trash2,
  Wifi,
  X,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { isTauri } from "@/services/tauri";
import { cn, formatBytes } from "@/lib/utils";
import { Button } from "@/components/ui/Button";
import { Input, Select } from "@/components/ui/Input";
import { NetworkCheckHistoryPanel } from "@/features/toolbox/network-check/NetworkCheckHistoryPanel";
import { DiagnosticsPanel } from "@/features/toolbox/network-check/NetworkLive";
import { SpeedChart } from "./SpeedChart";
import { SpeedHistoryPanel } from "./SpeedHistoryPanel";
import { niceSpeedScale, SpeedGauge } from "./SpeedGauge";
import {
  addCheckHistory, cleanUrl, safeProbe, historyTarget,
  buildCurlCommand,
  buildTargetUrl,
  checkPortList,
  checkTargetLabel,
  exportFilename,
  isPrivateTarget,
  loadCheckHistory,
  probeToMarkdown,
  saveCheckHistory,
  type NetworkCheckHistoryEntry,
} from "@/features/toolbox/network-check/network-check-history";
import {
  networkCheckApi,
  speedTestApi,
  type IpInfo,
  type ProbeEndpoint,
  type ProbeOptions,
  type ProbeProgressEvent,
  type SpeedTestNode,
  type TargetProbe,
} from "./speed-test-api";
import {
  addSpeedReport,
  downloadTextFile,
  loadSpeedReports,
  saveSpeedReports,
  type SpeedTestReport,
} from "./speed-test-history";

const status = {
  idle: "等待测速", latency: "正在测量延迟", download: "正在下载", upload: "正在上传",
  completed: "测速完成", cancelled: "已取消测速", error: "测速失败",
};

const directions = [
  { id: "download", label: "下载", icon: ArrowDownToLine, color: "#10b7cf" },
  { id: "upload", label: "上传", icon: ArrowUpFromLine, color: "#8973e8" },
] as const;

const probePresets = ["example.com", "baidu.com", "github.com", "cloudflare.com"];
const recentProbeKey = "ybox.network-check-recent";
const stageSteps = [
  { id: "latency", label: "延迟" },
  { id: "download", label: "下载" },
  { id: "upload", label: "上传" },
] as const;

function embeddedPort(value: string): number | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.includes("://")) {
    try {
      const parsed = new URL(trimmed);
      if (!parsed.port) return undefined;
      const port = Number(parsed.port);
      return port > 0 && port <= 65535 ? port : undefined;
    } catch {
      return undefined;
    }
  }
  const withoutPath = trimmed.split(/[/?#]/)[0];
  if (withoutPath.startsWith("[")) {
    const match = withoutPath.match(/^\[[^\]]+\]:(\d+)$/);
    if (!match) return undefined;
    const port = Number(match[1]);
    return port > 0 && port <= 65535 ? port : undefined;
  }
  const match = withoutPath.match(/^[^:]+:(\d+)$/);
  if (!match) return undefined;
  const port = Number(match[1]);
  return port > 0 && port <= 65535 ? port : undefined;
}

function embeddedPath(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.includes("://")) {
    try {
      const parsed = new URL(trimmed);
      const path = `${parsed.pathname}${parsed.search}`;
      return path && path !== "/" ? path : undefined;
    } catch {
      return undefined;
    }
  }
  const index = trimmed.search(/[/?]/);
  if (index < 0) return undefined;
  const raw = trimmed.slice(index).split("#")[0];
  if (!raw) return undefined;
  const path = raw.startsWith("/") ? raw : `/${raw}`;
  return path === "/" ? undefined : path;
}

const allCheckIds = ["dns", "icmp", "tcp", "http", "tls"] as const;
type CheckId = (typeof allCheckIds)[number];
const probeStageLabels: Record<string, string> = {
  dns: "DNS",
  icmp: "ICMP",
  tcp: "TCP",
  http: "HTTP/HTTPS",
  tls: "TLS",
  dual: "双栈",
};

function parsePorts(text: string): { ports: number[]; error?: string } {
  const tokens = text
    .split(/[,，\s]+/)
    .map((token) => token.trim())
    .filter(Boolean);
  if (!tokens.length) return { ports: [] };
  const ports: number[] = [];
  for (const token of tokens) {
    if (!/^\d{1,5}$/.test(token) || Number(token) < 1 || Number(token) > 65535) {
      return { ports: [], error: "公网端口应为 1–65535 之间的整数" };
    }
    const value = Number(token);
    if (!ports.includes(value)) ports.push(value);
  }
  if (ports.length > 8) return { ports: [], error: "最多同时检测 8 个端口" };
  return { ports };
}

function targetToRecent(input: string, portText: string): RecentProbe | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  let host = trimmed;
  let port = embeddedPort(trimmed);
  const path = embeddedPath(trimmed);
  if (trimmed.includes("://")) {
    try {
      host = new URL(trimmed).hostname;
    } catch {
      return null;
    }
  } else {
    const index = trimmed.search(/[/?#]/);
    host = index >= 0 ? trimmed.slice(0, index) : trimmed;
    if (host.startsWith("[")) {
      const end = host.indexOf("]");
      if (end > 0) host = host.slice(1, end);
    } else {
      const colon = host.lastIndexOf(":");
      if (colon > 0 && host.indexOf(":") === colon) {
        const maybe = Number(host.slice(colon + 1));
        if (maybe > 0 && maybe <= 65535) {
          port = maybe;
          host = host.slice(0, colon);
        }
      }
    }
  }
  host = host.replace(/^\[|\]$/g, "");
  const parsedPorts = parsePorts(portText).ports;
  if (parsedPorts.length) port = parsedPorts[0];
  if (!host) return null;
  return {
    host,
    scheme: /^https:\/\//i.test(trimmed) ? "https" : /^http:\/\//i.test(trimmed) ? "http" : null,
    ...(port ? { port } : {}),
    ...(path ? { path } : {}),
  };
}

interface RecentProbe {
  scheme?: TargetProbe['scheme'];
  host: string;
  port?: number;
  path?: string;
  pinned?: boolean;
}

function recentKey(item: RecentProbe) {
  return `${(item.scheme??"")+"|"+item.host.toLowerCase()}|${item.port ?? ""}|${item.path && item.path !== "/" ? item.path : "/"}`;
}

function recentTarget(item: RecentProbe) {
  const host = item.host.includes(":") && !item.host.startsWith("[") ? `[${item.host}]` : item.host;
  const port = item.port ? `:${item.port}` : "";
  const path = item.path && item.path !== "/" ? item.path : "";
  return (item.scheme ? item.scheme+"://" : "")+host+port+path;
}

function normalizeRecentProbes(items: RecentProbe[]): RecentProbe[] {
  const seen = new Set<string>();
  const unique = items.filter((item) => {
    const key = recentKey(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const pinned = unique.filter((item) => item.pinned).slice(0, 6);
  const recent = unique.filter((item) => !item.pinned).slice(0, 5);
  return [...pinned, ...recent];
}

function loadRecentProbes(): RecentProbe[] {
  try {
    const raw = localStorage.getItem(recentProbeKey);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return normalizeRecentProbes(parsed
      .filter((item): item is RecentProbe =>
        Boolean(item) && typeof item === "object" && typeof (item as RecentProbe).host === "string" && (item as RecentProbe).host.length > 0)
      .map((item) => ({
        host: item.host,
        scheme:item.scheme==="https"||item.scheme==="http"?item.scheme:null,
        port: typeof item.port === "number" && item.port > 0 ? item.port : undefined,
        path: typeof item.path === "string" && item.path.startsWith("/") ? cleanUrl(item.path) : undefined,
        pinned: item.pinned === true,
      })));
  } catch {
    return [];
  }
}

function saveRecentProbes(items: RecentProbe[]) {
  try {
    localStorage.setItem(recentProbeKey, JSON.stringify(normalizeRecentProbes(items)));
  } catch {
    // 忽略本地存储不可用的情况
  }
}

const lastProbeKey = "ybox.network-check-last";

interface LastProbeSummary {
  pingMs: number | null;
  httpsMs: number | null;
  httpsStatus: number | null;
  at: number;
}

function loadLastProbes(): Record<string, LastProbeSummary> {
  try {
    const raw = localStorage.getItem(lastProbeKey);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const result: Record<string, LastProbeSummary> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!key.startsWith("v2:") || key.includes("?") || !value || typeof value !== "object") continue;
      const item = value as Partial<LastProbeSummary>;
      if (typeof item.at !== "number") continue;
      result[key] = {
        pingMs: typeof item.pingMs === "number" ? item.pingMs : null,
        httpsMs: typeof item.httpsMs === "number" ? item.httpsMs : null,
        httpsStatus: typeof item.httpsStatus === "number" ? item.httpsStatus : null,
        at: item.at,
      };
    }
    return result;
  } catch {
    return {};
  }
}

function saveLastProbes(map: Record<string, LastProbeSummary>) {
  try {
    localStorage.setItem(lastProbeKey, JSON.stringify(Object.fromEntries(Object.entries(map).filter(([key])=>!key.includes("?")).slice(-100))));
  } catch {
    // 忽略本地存储不可用的情况
  }
}

function customPortList(probe: TargetProbe) {
  if (probe.customPorts && probe.customPorts.length > 0) return probe.customPorts;
  if (probe.customPortNumber != null && probe.customPort) {
    return [{ port: probe.customPortNumber, endpoint: probe.customPort }];
  }
  return [];
}

function probeReachable(probe: TargetProbe) {
  if (
    probe.https.reachable ||
    probe.http.reachable ||
    probe.tcp80.reachable ||
    probe.tcp443.reachable ||
    probe.icmp.received > 0 ||
    customPortList(probe).some((item) => item.endpoint.reachable)
  ) {
    return true;
  }
  const connectivitySkipped = probe.http.skipped && probe.https.skipped && probe.tcp80.skipped && probe.icmp.skipped;
  if (connectivitySkipped) return probe.dns.skipped ? true : probe.dns.resolved;
  return false;
}

function probeDiagnosis(probe: TargetProbe): string | null {
  if (!probe.dns.resolved && !probe.dns.skipped) return "DNS 解析失败，请检查域名拼写或本地 DNS 网络。";
  const httpSkipped = probe.http.skipped && probe.https.skipped;
  const tlsSkipped = probe.https.tls?.skipped === true;
  if (!httpSkipped && !probe.https.reachable && probe.http.reachable) {
    return "HTTPS 不可达但 HTTP 可达，建议检查 443 端口、防火墙或 TLS 证书配置。";
  }
  if (!httpSkipped && !probe.https.reachable && /证书|tls|ssl/i.test(probe.https.message ?? "")) {
    return "HTTPS 证书校验失败，建议检查证书是否过期、域名是否匹配或中间证书是否完整。";
  }
  if (!httpSkipped && probe.https.reachable && probe.https.tls?.verifyOk === false) {
    return "HTTPS 可达但证书校验未通过，建议检查证书是否过期或域名不匹配。";
  }
  if (!httpSkipped && probe.https.reachable && probe.https.tls?.sanMatch === false) {
    return "HTTPS 证书与目标域名不匹配，建议检查证书 SAN 或自定义 SNI 配置。";
  }
  const httpsStatus = probe.https.status;
  if (!httpSkipped && probe.https.reachable && httpsStatus != null && httpsStatus >= 500) {
    return `HTTPS 返回 ${httpsStatus} 服务端错误，建议检查目标服务状态与后端日志。`;
  }
  if (!httpSkipped && probe.https.reachable && httpsStatus != null && httpsStatus >= 400) {
    return `HTTPS 返回 ${httpsStatus} 客户端错误，请检查访问路径或权限。`;
  }
  if (!httpSkipped && !probe.https.reachable && probe.http.reachable && probe.http.status != null && probe.http.status >= 400) {
    return `HTTP 返回 ${probe.http.status}，且 HTTPS 不可达，建议检查服务状态与 443 端口。`;
  }
  if (!httpSkipped && !probe.https.reachable && !probe.http.reachable && (probe.tcp80.reachable || probe.tcp443.reachable)) {
    return "端口可达但 HTTP/HTTPS 请求失败，建议检查服务响应、协议或防火墙策略。";
  }
  const tcpSkipped = probe.tcp80.skipped;
  if (!tcpSkipped && !probe.tcp80.reachable && !probe.tcp443.reachable && !customPortList(probe).some((item) => item.endpoint.reachable)) {
    return "目标端口均不可达，请检查网络、防火墙或目标服务是否在线。";
  }
  if (!tlsSkipped) {
    const days = probe.https.tls?.daysRemaining;
    if (days != null && days <= 0) return "HTTPS 证书已过期，请及时更换证书。";
    if (days != null && days < 30) return `HTTPS 证书将在 ${days} 天后过期，建议尽快续期。`;
  }
  return null;
}

function probeSeverity(probe: TargetProbe): "success" | "warning" | "danger" {
  if ((!probe.dns.resolved && !probe.dns.skipped) || !probeReachable(probe)) return "danger";
  if (probeDiagnosis(probe)) return "warning";
  if ([probe.http.status, probe.https.status].some((status) => status != null && status >= 400)) return "warning";
  return "success";
}

function comparisonLines(comparison: { previous: LastProbeSummary; current: LastProbeSummary }) {
  const lines: string[] = [];
  if (comparison.previous.pingMs != null && comparison.current.pingMs != null) {
    const delta = comparison.current.pingMs - comparison.previous.pingMs;
    lines.push(`Ping ${comparison.previous.pingMs.toFixed(2)} ms → ${comparison.current.pingMs.toFixed(2)} ms（${delta >= 0 ? "+" : ""}${delta.toFixed(2)} ms）`);
  }
  if (comparison.previous.httpsMs != null && comparison.current.httpsMs != null) {
    const delta = comparison.current.httpsMs - comparison.previous.httpsMs;
    lines.push(`HTTPS ${comparison.previous.httpsMs.toFixed(2)} ms → ${comparison.current.httpsMs.toFixed(2)} ms（${delta >= 0 ? "+" : ""}${delta.toFixed(2)} ms）`);
  }
  if (comparison.previous.httpsStatus !== comparison.current.httpsStatus) {
    lines.push(`HTTPS 状态 ${comparison.previous.httpsStatus ?? "不可达"} → ${comparison.current.httpsStatus ?? "不可达"}`);
  }
  return lines;
}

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

function endpointValue(endpoint?: ProbeEndpoint | null, kind: "latency" | "status" = "latency") {
  if (!endpoint) return "—";
  if (!endpoint.reachable) return "—";
  if (kind === "status") return endpoint.status != null ? String(endpoint.status) : "可达";
  return endpoint.latencyMs != null ? `${endpoint.latencyMs.toFixed(2)} ms` : "可达";
}

function endpointDetail(endpoint?: ProbeEndpoint | null, kind: "latency" | "status" = "latency") {
  if (!endpoint) return "等待检测";
  if (endpoint.skipped) return "已跳过";
  if (!endpoint.reachable) return endpoint.message || "不可达";
  if (kind === "status") return endpoint.latencyMs != null ? `${endpoint.latencyMs.toFixed(2)} ms` : "可达";
  return "TCP 可达";
}

function latencyTone(ms?: number | null) {
  if (ms == null) return "text-muted-foreground";
  if (ms < 80) return "text-success";
  if (ms < 160) return "text-emerald-500";
  if (ms < 300) return "text-warning";
  return "text-danger";
}

function probeSummary(probe: TargetProbe) {
  const parts: string[] = [];
  if (probe.path && probe.path !== "/") parts.push(`路径 ${probe.path}`);
  if (probe.https.skipped) parts.push("HTTPS 已跳过");
  else parts.push(probe.https.reachable ? `HTTPS ${probe.https.status ?? "可达"}（${endpointValue(probe.https)}）` : "HTTPS 不可达");
  if (probe.http.skipped) parts.push("HTTP 已跳过");
  else parts.push(probe.http.reachable ? `HTTP ${probe.http.status ?? "可达"}（${endpointValue(probe.http)}）` : "HTTP 不可达");
  if (probe.tcp80.skipped && probe.tcp443.skipped) {
    parts.push("TCP 已跳过");
  } else {
    const tcp = [probe.tcp80.reachable ? "80" : "", probe.tcp443.reachable ? "443" : ""].filter(Boolean);
    parts.push(tcp.length ? `TCP ${tcp.join("/")} 可达` : "TCP 80/443 均不可达");
  }
  for (const item of customPortList(probe)) {
    parts.push(`端口 ${item.port} ${item.endpoint.skipped ? "已跳过" : item.endpoint.reachable ? endpointValue(item.endpoint) : "不可达"}`);
  }
  const reachable = probeReachable(probe);
  return `${reachable ? "目标可达" : "目标不可达"}：${parts.join("，")}`;
}

function PortResultCard({ label, endpoint, kind = "latency" }: {
  label: string;
  endpoint?: ProbeEndpoint | null;
  kind?: "latency" | "status";
}) {
  const tone = !endpoint?.reachable
    ? "text-muted-foreground"
    : kind === "status"
      ? "text-foreground"
      : latencyTone(endpoint.latencyMs);
  return (
    <div className="rounded-xl border border-border bg-panel-subtle px-3 py-2.5">
      <p className="text-[11px] font-medium text-muted-foreground">{label}</p>
      <p className={cn("mt-1 text-lg font-semibold tabular-nums", tone)}>{endpointValue(endpoint, kind)}</p>
      <p className={cn("mt-0.5 truncate text-[11px]", endpoint && !endpoint.reachable && !endpoint.skipped ? "text-danger" : "text-muted-foreground")} title={endpointDetail(endpoint, kind)}>
        {endpointDetail(endpoint, kind)}
      </p>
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
  const test = useSpeedTest();
  const { settings, rounds, resolved, retried, measuredAt, node, lite, selectLite, previous, finishedAt, state, running, stopping, metrics, samples, view, setView, error, failedStage, selectNode, start, stop, retryFailedStage } = test;
  const direction = state === "upload" || state === "download" ? state : view;
  const data = (id: "download" | "upload") => metrics[id] ?? samples[id].at(-1);
  const current = data(direction);
  const scale = niceSpeedScale(Math.max(0, current?.mbps ?? 0, ...samples[direction].map(s => s.mbps)));
  const gauge = directions[direction === "download" ? 0 : 1];
  const [ipInfo, setIpInfo] = useState<IpInfo | null>(null);
  const [ipLoading, setIpLoading] = useState(native);
  const [ipError, setIpError] = useState("");
  const ipRequestId = useRef(0);
  const [target, setTarget] = useState("");
  const [targetPort, setTargetPort] = useState("");
  const [probing, setProbing] = useState(false);
  const [probe, setProbe] = useState<TargetProbe | null>(null);
  const [probeError, setProbeError] = useState("");
  const [probeNotice, setProbeNotice] = useState("");
  const [timeoutMs, setTimeoutMs] = useState(5000);
  const [httpMethod, setHttpMethod] = useState<"GET" | "HEAD">("GET");
  const [ipFamily, setIpFamily] = useState<"auto" | "ipv4" | "ipv6" | "both">("auto");
  const [dnsServer, setDnsServer] = useState("");
  const [customDns, setCustomDns] = useState("");
  const [recordType, setRecordType] = useState("ALL");
  const [sampleCount, setSampleCount] = useState(3);
  const [checks, setChecks] = useState<Record<CheckId, boolean>>({ dns: true, icmp: true, tcp: true, http: true, tls: true });
  const [hostHeader, setHostHeader] = useState("");
  const [sni, setSni] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [probeStages, setProbeStages] = useState<Record<string, "done" | "error">>({});
  const [history, setHistory] = useState<NetworkCheckHistoryEntry[]>(() => loadCheckHistory());
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [recentProbes, setRecentProbes] = useState<RecentProbe[]>(() => loadRecentProbes());
  const [probeComparison, setProbeComparison] = useState<{ previous: LastProbeSummary; current: LastProbeSummary } | null>(null);
  const [reports, setReports] = useState<SpeedTestReport[]>(() => loadSpeedReports());
  const probeRequestId = useRef(0);
  const probeRunIdRef = useRef<string | null>(null);
  const probeUnlistenRef = useRef<(() => void) | null>(null);
  const lastRequestRef = useRef<{ host: string; ports: number[]; options: ProbeOptions } | null>(null);
  const recordedAtRef = useRef<number | undefined>(undefined);
  const lastProbesRef = useRef<Record<string, LastProbeSummary> | null>(null);
  if (!lastProbesRef.current) lastProbesRef.current = loadLastProbes();

  useEffect(() => {
    // Rewrite pre-redaction caches once on first use.
    saveCheckHistory(loadCheckHistory());
    saveRecentProbes(loadRecentProbes());
    saveLastProbes(lastProbesRef.current??{});
  }, []);

  useEffect(() => () => {
    const id=probeRunIdRef.current;
    if(id) void networkCheckApi.cancel(id).catch(()=>undefined);
    ipRequestId.current += 1;
    probeRequestId.current += 1;
    probeUnlistenRef.current?.();
    probeUnlistenRef.current = null;
  }, []);

  useEffect(() => {
    if (state !== "completed" || finishedAt == null || !metrics.download || !metrics.upload || metrics.latencyMs == null || metrics.jitterMs == null) return;
    if (recordedAtRef.current === finishedAt) return;
    recordedAtRef.current = finishedAt;
    const paths = new Set(rounds.flatMap(r => [r.path, r.download.path, r.upload.path]).flatMap(p => p ? [p.viaProxy] : []));
    const report: SpeedTestReport = {
      transport: paths.size > 1 ? "mixed" : paths.has(true) ? "proxy" : paths.has(false) ? "system" : undefined,
      id: crypto.randomUUID(),
      finishedAt,
      node: resolved ?? node,
      rounds: rounds.length, family: settings.family, streams: settings.streams,
      downloadLoaded: metrics.download.loaded?.latencyMs, uploadLoaded: metrics.upload.loaded?.latencyMs,
      lite,
      downloadPeak: samples.download.length ? Math.max(...samples.download.map(p => p.mbps), ...rounds.map(r=>r.downloadPeak ?? 0)) : undefined,
      uploadPeak: samples.upload.length ? Math.max(...samples.upload.map(p => p.mbps), ...rounds.map(r=>r.uploadPeak ?? 0)) : undefined,
      retried, measuredAt, p95Ms:metrics.p95Ms,downloadBytes:rounds.reduce((s,r)=>s+r.download.bytes,0),uploadBytes:rounds.reduce((s,r)=>s+r.upload.bytes,0),
      downloadMbps: metrics.download.mbps,
      uploadMbps: metrics.upload.mbps,
      latencyMs: metrics.latencyMs,
      jitterMs: metrics.jitterMs,
    };
    setReports((current) => {
      const next = addSpeedReport(current, report);
      saveSpeedReports(next);
      return next;
    });
  }, [state, finishedAt, metrics, node, lite, retried, measuredAt, samples, rounds, resolved, settings]);

  const commandRef = useRef(command);
  commandRef.current = command;
  const commandId = command?.id;
  const speedActionsRef = useRef({ start, stop, selectNode });
  speedActionsRef.current = { start, stop, selectNode };

  useEffect(() => {
    const next = commandRef.current;
    if (!next) return;
    if (next.action === "cancel") {
      void speedActionsRef.current.stop();
      return;
    }
    if (next.action === "select") {
      if (next.node) speedActionsRef.current.selectNode(next.node);
      return;
    }
    void speedActionsRef.current.start(next.node);
  }, [commandId]);

  const [checkedAt, setCheckedAt] = useState<number>();
  const [exitChanged, setExitChanged] = useState(false);
  const lastExit = useRef<string | null>(null);
  function acceptExit(info: IpInfo) {
    setExitChanged(lastExit.current != null && lastExit.current !== info.ip);
    lastExit.current = info.ip;
    test.observeExit(info.source === "Cloudflare", !!info.path?.viaProxy);
    setCheckedAt(Date.now());
    setIpError("");
    setIpInfo(info);
  }

  async function loadIpInfo() {
    if (!native) return;
    const request = ++ipRequestId.current;
    setIpLoading(true);
    setIpError("");
    try {
      const info = await speedTestApi.ipInfo(settings.mode, undefined, settings.family === "auto" ? undefined : settings.family === "v6");
      if (request === ipRequestId.current) acceptExit(info);
    } catch (reason) {
      if (request === ipRequestId.current) {
        setIpInfo(null);
        setIpError(errorMessage(reason));
      }
    } finally {
      if (request === ipRequestId.current) setIpLoading(false);
    }
  }

  const loadIpInfoRef = useRef(loadIpInfo);
  loadIpInfoRef.current = loadIpInfo;

  useEffect(() => {
    setIpInfo(null);
    void loadIpInfoRef.current();
    return () => { ipRequestId.current++; };
  }, [settings.mode, settings.family]);

  useEffect(() => {
    if (!native || running) return;
    const refresh = () => {
      if (document.visibilityState === "visible" && !ipLoading) void loadIpInfoRef.current();
    };
    const timer = window.setInterval(refresh, 45000);
    window.addEventListener("focus", refresh);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [running, native, ipLoading, settings.mode, settings.family]);

  const finishedSnapshotRef = useRef({ state, metrics, rounds, acceptExit });
  finishedSnapshotRef.current = { state, metrics, rounds, acceptExit };

  useEffect(() => {
    const snapshot = finishedSnapshotRef.current;
    if (snapshot.state !== "completed" || !snapshot.metrics.download?.exit) return;
    ipRequestId.current++;
    setIpLoading(false);
    const last = snapshot.rounds.at(-1)?.download ?? snapshot.metrics.download;
    snapshot.acceptExit({ ...last.exit ?? snapshot.metrics.download.exit, path: last.path });
  }, [finishedAt]);

  const ipLocation = ipInfo
    ? [ipInfo.country === "CN" ? "中国" : ipInfo.country, ipInfo.region, ipInfo.city].filter(Boolean).join(" ") || "未知"
    : "";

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

  function currentProbeOptions(): ProbeOptions {
    const selectedChecks = allCheckIds.filter((id) => checks[id]);
    return {
      timeoutMs,
      method: httpMethod,
      ipFamily,
      dnsServer: customDns.trim() || dnsServer || null,
      recordTypes: recordType === "ALL" ? null : [recordType],
      samples: sampleCount,
      checks: selectedChecks.length ? selectedChecks : [...allCheckIds],
      hostHeader: hostHeader.trim() || null,
      sni: sni.trim() || null,
    };
  }

  function addRecentProbe(item: RecentProbe) {
    if (isPrivateTarget(item.host)) return;
    const entry = {...item,path:item.path ? cleanUrl(item.path) : undefined};
    setRecentProbes((current) => {
      const key = recentKey(entry);
      const existing = current.find((item) => recentKey(item) === key);
      const withPin = existing?.pinned ? { ...entry, pinned: true } : entry;
      const next = normalizeRecentProbes([withPin, ...current.filter((item) => recentKey(item) !== key)]);
      saveRecentProbes(next);
      return next;
    });
  }

  async function executeProbe(rawHost: string, portText: string, options: ProbeOptions) {
    if (!native) return;
    const host = rawHost.trim();
    if (!host) {
      setProbeError("请输入域名或 IP 地址");
      return;
    }
    const trimmedPort = portText.trim();
    let ports: number[] = [];
    if (trimmedPort) {
      const parsed = parsePorts(trimmedPort);
      if (parsed.error) {
        setProbeError(parsed.error);
        return;
      }
      ports = parsed.ports;
    } else {
      const derived = embeddedPort(host);
      if (derived != null) {
        ports = [derived];
        setTargetPort(String(derived));
      }
    }
    const request = ++probeRequestId.current;
    const runId = crypto.randomUUID();
    probeRunIdRef.current = runId;
    setProbeStages({});
    setProbing(true);
    setProbeError("");
    setProbeNotice("");
    let unlisten: (() => void) | undefined;
    try {
      unlisten = await listen<ProbeProgressEvent>("network-probe-progress", ({ payload }) => {
        if (payload.runId !== runId || request !== probeRequestId.current) return;
        setProbeStages((current) => ({ ...current, [payload.stage]: payload.ok ? "done" : "error" }));
      });
    } catch {
      unlisten = undefined;
    }
    if (request !== probeRequestId.current) {
      unlisten?.();
      return;
    }
    try {
      probeUnlistenRef.current=unlisten??null;
      const result = await networkCheckApi.probe(host, ports.length ? ports : undefined, options, runId);
      if (request === probeRequestId.current) {
        // Keep actions on the displayed result tied to its own request after a failure.
        lastRequestRef.current = { host, ports, options };
        setProbe(result);
        const at = Date.now();
        const summary: LastProbeSummary = {
          pingMs: result.ping.latencyMs,
          httpsMs: result.https.latencyMs,
          httpsStatus: result.https.status,
          at,
        };
        const resultPath = result.path && result.path !== "/" ? result.path : "/";
        const primaryPort = result.customPortNumber ?? result.customPorts?.[0]?.port;
        const compareKey="v2:"+JSON.stringify([result.scheme??null,result.host.toLowerCase(),checkPortList(result),resultPath,options]);
        const previousSummary = lastProbesRef.current?.[compareKey];
        const nextComparison = previousSummary ? { previous: previousSummary, current: summary } : null;
        setProbeComparison(nextComparison);
        const nextMap = isPrivateTarget(result.host)?(lastProbesRef.current??{}):{ ...(lastProbesRef.current ?? {}), [compareKey]: summary };
        lastProbesRef.current = nextMap;
        if(!isPrivateTarget(result.host))saveLastProbes(nextMap);
        addRecentProbe({
          host: result.host,scheme: result.scheme,
          ...(primaryPort != null ? { port: primaryPort } : {}),
          ...(resultPath !== "/" ? { path: resultPath } : {}),
        });
        const entry: NetworkCheckHistoryEntry = {
          id: crypto.randomUUID(),
          at,
          probe: result, options,
          diagnosis: probeDiagnosis(result),
          comparison: nextComparison ? comparisonLines(nextComparison) : [],
        };
        if(!isPrivateTarget(result.host))setHistory((current) => {
          const next = addCheckHistory(current, entry);
          saveCheckHistory(next);
          return next;
        });
      }
    } catch (reason) {
      if (request === probeRequestId.current) {
        setProbeError(errorMessage(reason));
        const entry = targetToRecent(host, trimmedPort);
        if (entry) addRecentProbe(entry);
      }
    } finally {
      unlisten?.();
      if (probeUnlistenRef.current === unlisten) probeUnlistenRef.current = null;
      if (request === probeRequestId.current) {
        setProbing(false);
        probeRunIdRef.current = null;
      }
    }
  }

  async function runProbe(hostOverride?: string, portOverride?: string) {
    const host = (hostOverride ?? target).trim();
    const portText = portOverride ?? targetPort;
    await executeProbe(host, portText, currentProbeOptions());
  }

  function reprobe() {
    const last = lastRequestRef.current;
    if (!last) return;
    void executeProbe(last.host, last.ports.join(", "), last.options);
  }

  function cancelProbe() {
    if (!probing) return;
    probeRequestId.current += 1;
    setProbing(false);
    setProbeError("");
    const entry = targetToRecent(target, targetPort);
    if (entry) addRecentProbe(entry);
    probeUnlistenRef.current?.();
    probeUnlistenRef.current = null;
    const runId = probeRunIdRef.current;
    probeRunIdRef.current = null;
    if(runId){
      const cancelledRequest=probeRequestId.current;
      setProbeNotice("正在取消检测…");
      void networkCheckApi.cancel(runId).then(
        ()=>{if(probeRequestId.current===cancelledRequest)setProbeNotice("已取消检测")},
        ()=>{if(probeRequestId.current===cancelledRequest)setProbeNotice("未能确认后台检测已停止")}
      );
    }
  }

  function saveAndSetRecent(next: RecentProbe[]) {
    const normalized = normalizeRecentProbes(next);
    setRecentProbes(normalized);
    saveRecentProbes(normalized);
  }

  function togglePinRecent(item: RecentProbe) {
    const key = recentKey(item);
    saveAndSetRecent(recentProbes.map((entry) =>
      recentKey(entry) === key ? { ...entry, pinned: !entry.pinned } : entry));
  }

  function removeRecent(item: RecentProbe) {
    const key = recentKey(item);
    saveAndSetRecent(recentProbes.filter((entry) => recentKey(entry) !== key));
  }

  function clearRecent() {
    saveAndSetRecent(recentProbes.filter((entry) => entry.pinned));
  }

  function clearPinned() {
    saveAndSetRecent(recentProbes.filter((entry) => !entry.pinned));
  }

  function joinMonitor() {
    if (!probe) return;
    const url = buildTargetUrl(safeProbe(probe));
    const allowPrivate = isPrivateTarget(probe.host);
    try {
      const raw = localStorage.getItem("ybox.ops.monitors");
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      const list = Array.isArray(parsed)
        ? parsed.filter((item): item is { id: string; url: string; allowPrivate?: boolean } =>
          Boolean(item) && typeof item === "object" && typeof (item as { url?: unknown }).url === "string")
        : [];
      if (list.some((item) => item.url === url)) {
        toast.info("该地址已在网页监控中");
        return;
      }
      list.push({ id: crypto.randomUUID(), url, allowPrivate });
      localStorage.setItem("ybox.ops.monitors", JSON.stringify(list));
      toast.success("已加入网页监控", {
        description: allowPrivate ? "检测到内网/本机目标，已允许监控内网地址。" : "可在 运维 → 网页监控 中查看和管理。",
      });
    } catch (reason) {
      toast.error("加入网页监控失败", { description: errorMessage(reason) });
    }
  }

  function exportReport(format: "json" | "md" = "json") {
    if (!probe) return;
    if (format === "md") {
      const entry: NetworkCheckHistoryEntry = { id: "export", at: Date.now(), probe, diagnosis, comparison };
      downloadTextFile(exportFilename(probe, "md"), probeToMarkdown(entry), "text/markdown;charset=utf-8");
      toast.success("已导出 Markdown 报告");
      return;
    }
    const payload = { exportedAt: new Date().toISOString(), probe:safeProbe(probe), diagnosis, comparison };
    downloadTextFile(exportFilename(probe, "json"), JSON.stringify(payload, null, 2), "application/json");
    toast.success("已导出检测报告");
  }

  function openTarget() {
    if (!probe) return;
    void networkCheckApi.openTarget(buildTargetUrl(probe)).then(
      () => undefined,
      (reason) => toast.error("无法打开目标", { description: errorMessage(reason) }),
    );
  }

  async function copyCurl() {
    if (!probe) return;
    const last = lastRequestRef.current;
    try {
      await navigator.clipboard.writeText(buildCurlCommand(probe, last?.options));
      toast.success("已复制 cURL 命令");
    } catch {
      toast.error("无法访问剪贴板");
    }
  }

  function viewHistory(entry: NetworkCheckHistoryEntry) {
    setProbe(entry.probe);
    setProbeComparison(null);
    setProbeError("");
    setProbeNotice("已加载历史检测结果");
    restoreHistory(entry);
    if(entry.omittedQuery)setProbeNotice("已加载历史检测结果，查询参数未保存，重测前请按需补充。");
    document.getElementById("network-check")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  }

  function restoreHistory(entry: NetworkCheckHistoryEntry) {
    const host=historyTarget(entry.probe);
    const ports=checkPortList(entry.probe);
    const options=entry.options??currentProbeOptions();
    setTarget(host);
    setTargetPort(ports.join(", "));
    setTimeoutMs(options.timeoutMs);
    setHttpMethod(options.method);
    setIpFamily(options.ipFamily);
    setSampleCount(options.samples??3);
    setRecordType(options.recordTypes?.[0]??"ALL");
    const dns=options.dnsServer??"";
    const preset=["","223.5.5.5","119.29.29.29","8.8.8.8","1.1.1.1"].includes(dns);
    setDnsServer(preset?dns:"");
    setCustomDns(preset?"":dns);
    setHostHeader(options.hostHeader??"");
    setSni(options.sni??"");
    setChecks(Object.fromEntries(allCheckIds.map(key=>[key,options.checks?.includes(key)??true])) as Record<CheckId,boolean>);
    lastRequestRef.current={host,ports,options};
    return {host,ports,options};
  }

  function retestHistory(entry: NetworkCheckHistoryEntry) {
    if(entry.omittedQuery){viewHistory(entry);return;}
    const {host,ports,options}=restoreHistory(entry);
    void executeProbe(host, ports.join(","), options);
  }

  function removeHistory(id: string) {
    setHistory((current) => {
      const next = current.filter((item) => item.id !== id);
      saveCheckHistory(next);
      return next;
    });
  }

  function clearHistory() {
    setHistory([]);
    lastProbesRef.current={};saveLastProbes({});
    saveCheckHistory([]);
  }

  function toggleSection(id: string) {
    setCollapsed((current) => ({ ...current, [id]: !current[id] }));
  }

  async function copyProbe(current=probe) {
    if (!current) return;
    const probe=safeProbe(current);
    const lines = [
      `YBox 网络检测 · ${checkTargetLabel(probe)}`,
      probeSummary(probe),
      `实际探测 IP：${probe.probeIp ?? "—"}`,
      `本机 Ping（TCP 握手）：${endpointValue(probe.ping)}`,
      `TCP 80：${probe.tcp80.reachable ? endpointValue(probe.tcp80) : endpointDetail(probe.tcp80)}`,
      `TCP 443：${probe.tcp443.reachable ? endpointValue(probe.tcp443) : endpointDetail(probe.tcp443)}`,
      `HTTP：${endpointValue(probe.http, "status")}（${endpointDetail(probe.http, "status")}${probe.http.httpVersion ? ` · ${probe.http.httpVersion}` : ""}）`,
      `HTTPS：${endpointValue(probe.https, "status")}（${endpointDetail(probe.https, "status")}${probe.https.httpVersion ? ` · ${probe.https.httpVersion}` : ""}）`,
    ];
    for (const item of customPortList(probe)) {
      lines.push(`端口 ${item.port}：${item.endpoint.reachable ? endpointValue(item.endpoint) : endpointDetail(item.endpoint)}`);
    }
    if (probe.dns.skipped) {
      lines.push("DNS：已跳过");
    } else if (probe.dns.resolved) {
      lines.push(`DNS：${probe.dns.addresses.join(", ")}${probe.dns.latencyMs != null ? `（${probe.dns.latencyMs.toFixed(2)} ms）` : ""}${probe.dns.server ? ` · 服务器 ${probe.dns.server}` : ""}`);
      if (probe.dns.cnameChain && probe.dns.cnameChain.length > 0) {
        lines.push(`CNAME 链：${probe.dns.cnameChain.join(" → ")}`);
      }
      for (const record of probe.dns.records ?? []) {
        lines.push(`DNS ${record.recordType}：${record.value}${record.ttl != null ? `（TTL ${record.ttl}s）` : ""}`);
      }
    } else {
      lines.push(`DNS：${probe.dns.message ?? "解析失败"}`);
    }
    lines.push(
      probe.icmp.skipped
        ? "ICMP Ping：已跳过"
        : probe.icmp.available
          ? `ICMP Ping：${probe.icmp.avgMs != null ? `${probe.icmp.avgMs.toFixed(2)} ms` : "—"}（发送 ${probe.icmp.sent} / 收到 ${probe.icmp.received}，丢包 ${probe.icmp.packetLossPercent ?? 0}%${probe.icmp.jitterMs != null ? `，抖动 ${probe.icmp.jitterMs.toFixed(2)} ms` : ""}${probe.icmp.targetIp ? `，目标 IP ${probe.icmp.targetIp}` : ""}）`
          : `ICMP Ping：${probe.icmp.message ?? "不可用"}`,
    );
    if (probe.https.tls && !probe.https.tls.skipped) {
      if (probe.https.tls.protocol) {
        lines.push(`TLS 协议：${probe.https.tls.protocol}${probe.https.tls.cipher ? ` · ${probe.https.tls.cipher}` : ""}`);
      }
      if (probe.https.tls.issuer) lines.push(`TLS 颁发者：${probe.https.tls.issuer}`);
      if (probe.https.tls.validTo) {
        const days = probe.https.tls.daysRemaining;
        lines.push(`TLS 有效期至：${probe.https.tls.validTo}${days != null ? `（剩余 ${days} 天）` : ""}`);
      }
      if (probe.https.tls.sans && probe.https.tls.sans.length > 0) {
        lines.push(`TLS SAN：${probe.https.tls.sans.join(", ")}${probe.https.tls.sanMatch != null ? `（${probe.https.tls.sanMatch ? "匹配" : "不匹配"}）` : ""}`);
      }
      if (probe.https.tls.chain && probe.https.tls.chain.length > 0) {
        lines.push(`TLS 证书链：${probe.https.tls.chain.length} 张`);
      }
    } else if (probe.https.tls?.skipped) {
      lines.push("TLS：已跳过");
    }
    if (probe.https.redirects.length > 0) {
      lines.push(`HTTPS 重定向：${probe.https.redirects.map((hop) => `${hop.status} ${hop.url}`).join(" → ")} → ${probe.https.finalUrl ?? ""}`);
    }
    if (probe.dualStack) {
      for (const family of [probe.dualStack.ipv4, probe.dualStack.ipv6]) {
        if (!family) continue;
        lines.push(`双栈 ${family.family}（${family.address}）：TCP ${endpointValue(family.tcpPort ?? family.tcp443)}，HTTPS ${endpointValue(family.https, "status")}（${endpointDetail(family.https, "status")}），HTTP ${endpointValue(family.http, "status")}（${endpointDetail(family.http, "status")}）`);
      }
    }
    const diagnosis = probeDiagnosis(probe);
    if (diagnosis) lines.push(`诊断建议：${diagnosis}`);
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      toast.success("已复制检测结论");
    } catch {
      toast.error("无法访问剪贴板");
    }
  }

  function removeReport(id: string) {
    setReports((current) => {
      const next = current.filter((item) => item.id !== id);
      saveSpeedReports(next);
      return next;
    });
  }

  function clearReports() {
    setReports([]);
    saveSpeedReports([]);
  }

  function startWebSpeedTest() {
    setCollapsed(current => ({...current, speed: false}));
    document.getElementById("speed-test-panel")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    if (!running && native) void start();
  }

  const diagnosis = probe ? probeDiagnosis(probe) : null;
  const comparison = probeComparison ? comparisonLines(probeComparison) : [];
  const severity = probe ? probeSeverity(probe) : "success";
  const detectedPort = embeddedPort(target);
  const detectedPath = embeddedPath(target);
  const probePorts = probe ? customPortList(probe) : [];
  const probePort = probePorts.find((item) => item.port !== 80 && item.port !== 443)?.port ?? null;
  const progressStages = [
    ...allCheckIds.filter((id) => checks[id]),
    ...(ipFamily === "both" ? ["dual"] : []),
  ];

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

  function renderRecentChip(item: RecentProbe) {
    const label = recentTarget(item);
    return (
      <span key={recentKey(item)} className="inline-flex items-center overflow-hidden rounded-md border border-border bg-panel-subtle text-[11px] text-muted-foreground">
        <button
          type="button"
          onClick={() => {
            const value = recentTarget(item);
            setTarget(value);
            setTargetPort(item.port ? String(item.port) : "");
            void runProbe(value, item.port ? String(item.port) : "");
          }}
          disabled={!native || probing}
          className="px-2 py-1 transition-colors hover:text-foreground disabled:opacity-50"
        >
          {label}
        </button>
        <button
          type="button"
          aria-label={item.pinned ? `取消固定 ${label}` : `固定 ${label}`}
          title={item.pinned ? "取消固定" : "固定目标"}
          onClick={() => togglePinRecent(item)}
          className={cn("grid size-6 place-items-center border-l border-border hover:text-foreground", item.pinned && "text-warning")}
        >
          <Star className="size-3" fill={item.pinned ? "currentColor" : "none"} />
        </button>
        <button
          type="button"
          aria-label={`删除 ${label}`}
          title="删除记录"
          onClick={() => removeRecent(item)}
          className="grid size-6 place-items-center border-l border-border hover:text-danger"
        >
          <Trash2 className="size-3" />
        </button>
      </span>
    );
  }

  return (
    <div className="@container min-h-0 flex-1 scroll-pt-20 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-4 px-4 py-4 @min-[800px]:px-6">
        <nav aria-label="页面分区" className="sticky top-0 z-10 -mx-1 flex rounded-xl bg-panel/95 p-1 shadow-xs backdrop-blur-sm flex-wrap items-center gap-1.5 text-[11px]">
          {[
            { id: "current-exit", section: "exit", label: "出口", full: "跳到当前出口" },
            { id: "speed-test-panel", section: "speed", label: "测速", full: "跳到网页测速" },
            { id: "speed-test-history", section: "history", label: "历史", full: "跳到测速历史" },
            { id: "network-quality", label: "诊断", full: "跳到网络质量" },
            { id: "network-check", section: "check", label: "检测", full: "跳到网络检测" },
            { id: "network-check-history", section: "checkHistory", label: "检测历史", full: "跳到检测历史" },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              aria-label={item.full}
              onClick={() => {
                const section = item.section;
                if (section) setCollapsed(current => ({ ...current, [section]: false }));
                document.getElementById(item.id)?.scrollIntoView?.({ behavior: "smooth", block: "start" });
              }}
              className="rounded-md border border-border bg-panel px-2 py-1 text-muted-foreground transition-colors hover:border-border-strong hover:text-foreground"
            >
              {item.label}
            </button>
          ))}
          <span className="ml-auto text-muted-foreground">本机网络工具</span>
        </nav>
        <section id="current-exit" aria-label="当前出口" className="rounded-2xl border border-border bg-panel p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="flex items-center gap-1.5 text-[13px] font-semibold"><Globe className="size-4 text-muted-foreground" />当前出口</h2>
              <p className="mt-0.5 text-[11px] text-muted-foreground">使用测速节点返回的 IP 核实出口。切换代理或 VPN 后可重新识别。</p>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <Select aria-label="测速网络路径" className="h-8 w-40 text-xs" value={settings.mode} disabled={running || stopping}
                onChange={e => test.configure({mode:e.target.value as typeof settings.mode})}>
                <option value="auto">自动 · 跟随系统</option>
                <option value="proxy">仅系统代理</option>
                <option value="system">系统路由 · VPN / TUN</option>
              </Select>
              <Button variant="ghost" size="sm" onClick={() => void loadIpInfo()} disabled={!native || ipLoading || running}>
                <RefreshCw className={cn("size-3.5", ipLoading && "animate-spin")} />重新识别
              </Button>
              <Button size="sm" disabled={!native || running || stopping || ipLoading}
                onClick={() => {setCollapsed(prev=>({...prev,speed:false})); void start("overseas");
                  document.getElementById("speed-test-panel")?.scrollIntoView?.({behavior:"smooth",block:"start"});}}>
                <Gauge size={14} />测当前出口
              </Button>
              <button
                type="button"
                aria-label={`${collapsed.exit ? "展开" : "折叠"}当前出口`}
                onClick={() => toggleSection("exit")}
                className="grid size-7 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                {collapsed.exit ? <ChevronRight className="size-4" /> : <ChevronDown className="size-4" />}
              </button>
            </div>
          </div>
          {!collapsed.exit && <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
            {ipInfo?.path && <span className="rounded-md bg-muted px-2 py-1 font-medium text-foreground">{ipInfo.path.label}</span>}
            {exitChanged && <span className="font-medium text-warning">公网出口已变化</span>}
            {checkedAt && ipInfo && <span>{new Date(checkedAt).toLocaleTimeString("zh-CN",{hour12:false})} 已核实</span>}
            <span>{settings.mode === "proxy" ? "必须经过系统代理，失败不直连。" : settings.mode === "system" ? "忽略应用层代理，按系统路由发包，适用于 VPN / TUN。" : "优先按系统代理规则访问，未匹配时跟随系统路由。"}
            测当前出口使用 Cloudflare，分流规则可能让不同网站使用不同出口。</span>
          </div>}
          {!collapsed.exit && (!native ? (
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
                  <Wifi className="size-3.5" />{ipInfo.source === "Cloudflare" ? "自治系统 · ASN" : "运营商"}
                </p>
                <p className="mt-1.5 break-words text-sm font-medium">{ipInfo.isp || "未知"}</p>
              </div>
            </div>
          ) : null)}
        </section>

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
              aria-label={`${collapsed.speed ? "展开" : "折叠"}网页测速`}
              onClick={() => toggleSection("speed")}
              className="grid size-7 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              {collapsed.speed ? <ChevronRight className="size-4" /> : <ChevronDown className="size-4" />}
            </button>
          </div>
          {!collapsed.speed && (<>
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

        <SpeedHistoryPanel
          reports={reports}
          onRemove={removeReport}
          onClear={clearReports}
          collapsed={Boolean(collapsed.history)}
          onToggleCollapse={() => toggleSection("history")}
        />
        <DiagnosticsPanel />
        <section id="network-check" aria-label="网络检测" className="space-y-3 rounded-2xl border border-border bg-panel p-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="flex items-center gap-1.5 text-[13px] font-semibold"><Network className="size-4 text-muted-foreground" />网络检测</h2>
              <p className="mt-0.5 text-[11px] leading-5 text-muted-foreground">从本机检测目标域名、IP 或 URL（含路径与查询参数）的 DNS 记录、ICMP Ping、TCP 端口、HTTP/HTTPS 详情与 TLS 证书；支持自定义 DNS 服务器、多端口、Host 头/SNI、采样次数与检测项选择，内网目标不自动保存。历史和报告省略查询参数，仅保留常用响应头。所有探测直连目标（不经过系统代理）；需要下载上传测速请点击「网页测速」。</p>
            </div>
            <button
              type="button"
              aria-label={`${collapsed.check ? "展开" : "折叠"}网络检测`}
              onClick={() => toggleSection("check")}
              className="grid size-7 shrink-0 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              {collapsed.check ? <ChevronRight className="size-4" /> : <ChevronDown className="size-4" />}
            </button>
          </div>
          {!collapsed.check && (<>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-56 flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={target}
                onChange={(event) => setTarget(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    void runProbe();
                  }
                }}
                aria-label="检测目标"
                placeholder="域名、IP 或 URL，例如 example.com/path"
                className="h-9 pl-8"
              />
            </div>
            <Input
              value={targetPort}
              onChange={(event) => setTargetPort(event.target.value.replace(/[^\d,，\s]/g, "").slice(0, 64))}
              aria-label="公网端口"
              placeholder="公网端口（可多个，逗号分隔）"
              inputMode="text"
              className="h-9 w-52"
            />
            <Button variant="default" className="h-9" disabled={!native || probing} onClick={() => void runProbe()}>
              {probing ? <LoaderCircle className="size-3.5 animate-spin" /> : <Network className="size-3.5" />}
              {probing ? "正在检测…" : "开始检测"}
            </Button>
            {probing && (
              <Button variant="danger" className="h-9" onClick={cancelProbe}>
                <Square className="size-3.5" />取消检测
              </Button>
            )}
            <Button variant="secondary" className="h-9" disabled={!native} onClick={startWebSpeedTest}>
              <Gauge className="size-3.5" />网页测速
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
            <label className="flex items-center gap-1">
              总超时
              <Select aria-label="检测超时" value={timeoutMs} disabled={probing} onChange={(event) => setTimeoutMs(Number(event.target.value))} className="h-7 text-[11px]">
                <option value={3000}>3 秒</option>
                <option value={5000}>5 秒</option>
                <option value={10000}>10 秒</option>
                <option value={30000}>30 秒</option>
              </Select>
            </label>
            <label className="flex items-center gap-1">
              方法
              <Select aria-label="HTTP 方法" value={httpMethod} disabled={probing} onChange={(event) => setHttpMethod(event.target.value as "GET" | "HEAD")} className="h-7 text-[11px]">
                <option value="GET">GET</option>
                <option value="HEAD">HEAD</option>
              </Select>
            </label>
            <label className="flex items-center gap-1">
              IP 协议
              <Select aria-label="IP 协议" value={ipFamily} disabled={probing} onChange={(event) => setIpFamily(event.target.value as "auto" | "ipv4" | "ipv6" | "both")} className="h-7 text-[11px]">
                <option value="auto">自动</option>
                <option value="ipv4">IPv4</option>
                <option value="ipv6">IPv6</option>
                <option value="both">双栈对比</option>
              </Select>
            </label>
            <label className="flex items-center gap-1">
              DNS 服务器
              <Select aria-label="DNS 服务器" value={dnsServer} disabled={probing} onChange={(event) => setDnsServer(event.target.value)} className="h-7 text-[11px]">
                <option value="">系统默认</option>
                <option value="223.5.5.5">223.5.5.5（阿里）</option>
                <option value="119.29.29.29">119.29.29.29（腾讯）</option>
                <option value="8.8.8.8">8.8.8.8（Google）</option>
                <option value="1.1.1.1">1.1.1.1（Cloudflare）</option>
              </Select>
            </label>
            <label className="flex items-center gap-1">
              记录类型
              <Select aria-label="记录类型" value={recordType} disabled={probing} onChange={(event) => setRecordType(event.target.value)} className="h-7 text-[11px]">
                <option value="ALL">全部记录</option>
                <option value="A">A</option>
                <option value="AAAA">AAAA</option>
                <option value="CNAME">CNAME</option>
                <option value="MX">MX</option>
                <option value="TXT">TXT</option>
              </Select>
            </label>
            <label className="flex items-center gap-1">
              采样
              <Select aria-label="采样次数" value={sampleCount} disabled={probing} onChange={(event) => setSampleCount(Number(event.target.value))} className="h-7 text-[11px]">
                <option value={1}>1 次</option>
                <option value={3}>3 次</option>
                <option value={5}>5 次</option>
              </Select>
            </label>
            <button
              type="button"
              aria-label={`${advancedOpen ? "收起" : "展开"}高级选项`}
              aria-expanded={advancedOpen}
              onClick={() => setAdvancedOpen((value) => !value)}
              className="inline-flex items-center gap-1 rounded-md border border-border bg-panel-subtle px-2 py-1 text-[11px] text-muted-foreground hover:text-foreground"
            >
              {advancedOpen ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}高级选项
            </button>
            {detectedPort != null && !targetPort.trim() && (
              <span>已从目标中识别端口 {detectedPort}，检测时会同时作为公网端口，非 80/443 端口也会用于 HTTP/HTTPS 与 TLS 探测。</span>
            )}
            {detectedPath && (
              <span>将检测路径 {detectedPath}。</span>
            )}
          </div>
          {advancedOpen && (
            <div aria-label="高级选项" className="space-y-2 rounded-xl border border-border bg-panel-subtle p-3 text-[11px]">
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-muted-foreground">检测项</span>
                {allCheckIds.map((id) => (
                  <label key={id} className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={checks[id]}
                      disabled={probing}
                      aria-label={`检测项 ${probeStageLabels[id]}`}
                      onChange={(event) => { if (!event.target.checked && Object.values(checks).filter(Boolean).length===1) return toast.error("请至少保留一项检测"); setChecks((current) => ({ ...current, [id]: event.target.checked })); }}
                      className="size-3.5 accent-primary"
                    />
                    {probeStageLabels[id]}
                  </label>
                ))}
                <span className="text-muted-foreground">取消勾选可跳过对应检测项以加快速度</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  value={hostHeader}
                  onChange={(event) => setHostHeader(event.target.value)}
                  aria-label="Host 头"
                  placeholder="自定义 Host 头（可选），如 example.com"
                  className="h-7 w-64 text-[11px]"
                />
                <Input
                  value={sni}
                  onChange={(event) => setSni(event.target.value)}
                  aria-label="SNI"
                  placeholder="自定义 SNI（可选），如 sni.example.com"
                  className="h-7 w-64 text-[11px]"
                />
                <Input
                  value={customDns}
                  onChange={(event) => setCustomDns(event.target.value)}
                  aria-label="自定义 DNS 服务器"
                  placeholder="自定义 DNS（可选），如 8.8.8.8:53"
                  className="h-7 w-64 text-[11px]"
                />
              </div>
              <p className="text-muted-foreground">公网端口可用逗号一次填写多个（最多 8 个）；非 80/443 的第一个端口同时用于 HTTP/HTTPS 与 TLS 探测；自定义 SNI 会以该名称作为 TLS SNI 与证书校验域名。</p>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="text-muted-foreground">常用目标</span>
            {probePresets.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => {
                  setTarget(preset);
                  setTargetPort("");
                  void runProbe(preset, "");
                }}
                disabled={!native || probing}
                className="rounded-md border border-border bg-panel-subtle px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:border-border-strong hover:text-foreground disabled:opacity-50"
              >
                {preset}
              </button>
            ))}
            {recentProbes.filter((item) => item.pinned).length > 0 && (
              <>
                <span className="ml-2 text-muted-foreground">固定目标</span>
                {recentProbes.filter((item) => item.pinned).map(renderRecentChip)}
                <button
                  type="button"
                  onClick={clearPinned}
                  className="rounded-md px-2 py-1 text-[11px] text-muted-foreground hover:text-danger"
                >
                  清空固定
                </button>
              </>
            )}
            {recentProbes.filter((item) => !item.pinned).length > 0 && (
              <>
                <span className="ml-2 text-muted-foreground">最近检测</span>
                {recentProbes.filter((item) => !item.pinned).map(renderRecentChip)}
                <button
                  type="button"
                  onClick={clearRecent}
                  className="rounded-md px-2 py-1 text-[11px] text-muted-foreground hover:text-danger"
                >
                  清空最近
                </button>
              </>
            )}
          </div>
          {!native && <p className="text-xs text-muted-foreground">网络检测需要在 YBox 桌面应用中运行。</p>}
          <div className="flex flex-wrap items-start gap-2">
            <div
              role={probeError ? "alert" : "status"}
              className={cn(
                "min-w-0 flex-1 rounded-xl border px-3.5 py-2.5 text-xs leading-5",
                probeError || (probe && severity === "danger")
                  ? "border-danger/25 bg-danger-soft text-danger"
                  : probe && severity === "warning"
                    ? "border-warning/25 bg-warning-soft text-warning"
                    : probe
                      ? "border-success/25 bg-success-soft text-success"
                      : "border-border bg-panel-subtle text-muted-foreground",
              )}
            >
              <p>{probeError || probeNotice || (probing ? "正在检测目标连通性…" : probe ? probeSummary(probe) : "还没有检测结论，输入域名或 IP 后点击「开始检测」。")}</p>
              {probeError && probe && <p className="mt-1 text-muted-foreground">本次检测失败，下方保留上一次检测结果。</p>}
              {probe && !probeError && (
                <div className="mt-1 space-y-0.5">
                  {diagnosis && <p className="text-warning">诊断建议：{diagnosis}</p>}
                  {comparison.length > 0 ? (
                    <p className="text-muted-foreground">与上次检测对比：{comparison.join("；")}</p>
                  ) : (
                    <p className="text-muted-foreground">{probeComparison === null ? "首次检测该目标，暂无历史对比。" : "与上次检测相比无可比延迟数据。"}</p>
                  )}
                </div>
              )}
            </div>
            {probe && (
              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                <Button variant="ghost" size="sm" onClick={() => void copyProbe()}>
                  <Copy className="size-3.5" />复制结论
                </Button>
                <Button variant="ghost" size="sm" onClick={() => void copyCurl()}>
                  <Terminal className="size-3.5" />复制 cURL
                </Button>
                <Button variant="ghost" size="sm" onClick={reprobe} disabled={!lastRequestRef.current || probing}>
                  <RefreshCw className="size-3.5" />重新检测
                </Button>
                <Button variant="ghost" size="sm" onClick={openTarget}>
                  <ExternalLink className="size-3.5" />打开目标
                </Button>
                <Button variant="ghost" size="sm" onClick={joinMonitor}>
                  <Plus className="size-3.5" />加入网页监控
                </Button>
                <Button variant="ghost" size="sm" onClick={() => exportReport("json")}>
                  <Download className="size-3.5" />导出报告
                </Button>
                <Button variant="ghost" size="sm" onClick={() => exportReport("md")}>
                  <Download className="size-3.5" />导出 Markdown
                </Button>
              </div>
            )}
          </div>
          {probing && (
            <div role="list" aria-label="检测进度" className="flex flex-wrap items-center gap-2 text-[11px]">
              {progressStages.map((stage) => {
                const stageState = probeStages[stage];
                return (
                  <span
                    key={stage}
                    role="listitem"
                    className={cn(
                      "inline-flex items-center gap-1 rounded-md border px-2 py-1",
                      stageState === "done" && "border-success/30 bg-success-soft text-success",
                      stageState === "error" && "border-danger/30 bg-danger-soft text-danger",
                      !stageState && "border-primary/40 bg-primary/10 text-primary",
                    )}
                  >
                    {!stageState && <LoaderCircle className="size-3 animate-spin" />}
                    {stageState === "done" && <Check className="size-3" />}
                    {stageState === "error" && <X className="size-3" />}
                    {probeStageLabels[stage] ?? stage}
                  </span>
                );
              })}
            </div>
          )}
          {probe && (
            <>
              <div className="grid gap-3 @min-[640px]:grid-cols-2 @min-[920px]:grid-cols-4">
                <div className="rounded-xl border border-border bg-panel-subtle px-3 py-2.5">
                  <p className="text-[11px] text-muted-foreground">本机 Ping（TCP 握手）</p>
                  <p className={cn("mt-1 text-lg font-semibold tabular-nums", probe.ping.reachable ? latencyTone(probe.ping.latencyMs) : "text-muted-foreground")}>{endpointValue(probe.ping)}</p>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">{endpointDetail(probe.ping)}</p>
                </div>
                <div className="rounded-xl border border-border bg-panel-subtle px-3 py-2.5">
                  <p className="text-[11px] text-muted-foreground">ICMP Ping</p>
                  <p className={cn("mt-1 text-lg font-semibold tabular-nums", probe.icmp.available && probe.icmp.avgMs != null ? latencyTone(probe.icmp.avgMs) : "text-muted-foreground")}>
                    {probe.icmp.available && probe.icmp.avgMs != null ? `${probe.icmp.avgMs.toFixed(2)} ms` : "—"}
                  </p>
                  <p className="mt-0.5 truncate text-[11px] text-muted-foreground" title={probe.icmp.message ?? undefined}>
                    {probe.icmp.skipped
                      ? "已跳过 ICMP 检测"
                      : probe.icmp.available
                        ? `丢包 ${probe.icmp.packetLossPercent ?? 0}% · ${probe.icmp.minMs ?? "—"}–${probe.icmp.maxMs ?? "—"} ms${probe.icmp.jitterMs != null ? ` · 抖动 ${probe.icmp.jitterMs.toFixed(2)} ms` : ""} · 发 ${probe.icmp.sent}/收 ${probe.icmp.received}${probe.icmp.targetIp ? ` · ${probe.icmp.targetIp}` : ""}`
                        : probe.icmp.message ?? "不可用"}
                  </p>
                </div>
                <div className="rounded-xl border border-border bg-panel-subtle px-3 py-2.5">
                  <p className="text-[11px] text-muted-foreground">{probePort ? `HTTP :${probePort}` : "HTTP"}</p>
                  <p className={cn("mt-1 text-lg font-semibold tabular-nums", probe.http.reachable ? "text-foreground" : "text-muted-foreground")}>{endpointValue(probe.http, "status")}</p>
                  <p className={cn("mt-0.5 truncate text-[11px]", probe.http.reachable ? "text-muted-foreground" : "text-danger")} title={endpointDetail(probe.http, "status")}>{endpointDetail(probe.http, "status")}</p>
                </div>
                <div className="rounded-xl border border-border bg-panel-subtle px-3 py-2.5">
                  <p className="text-[11px] text-muted-foreground">{probePort ? `HTTPS :${probePort}` : "HTTPS"}</p>
                  <p className={cn("mt-1 text-lg font-semibold tabular-nums", probe.https.reachable ? "text-foreground" : "text-muted-foreground")}>{endpointValue(probe.https, "status")}</p>
                  <p className={cn("mt-0.5 truncate text-[11px]", probe.https.reachable ? "text-muted-foreground" : "text-danger")} title={endpointDetail(probe.https, "status")}>{endpointDetail(probe.https, "status")}</p>
                </div>
              </div>
              <div className="grid gap-3 @min-[760px]:grid-cols-3">
                <div className="rounded-xl border border-border bg-panel-subtle p-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold">DNS 解析</h3>
                    <span className={cn("text-[11px] tabular-nums", probe.dns.resolved || probe.dns.skipped ? "text-muted-foreground" : "text-danger")}>
                      {probe.dns.skipped ? "已跳过" : probe.dns.resolved ? (probe.dns.latencyMs != null ? `${probe.dns.latencyMs.toFixed(2)} ms` : "已解析") : "解析失败"}
                    </span>
                  </div>
                  {probe.dns.skipped ? (
                    <p className="mt-2 text-[11px] text-muted-foreground">已跳过 DNS 检测</p>
                  ) : (
                    <>
                      <p className="mt-1 text-[11px] text-muted-foreground">
                        服务器：{probe.dns.server || "—"}
                        {probe.probeIp ? ` · 实际探测 IP：${probe.probeIp}` : ""}
                      </p>
                      {probe.dns.resolved ? (
                        <>
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {probe.dns.addresses.map((address) => (
                              <span key={address} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">
                                {address}
                                <span className="ml-1 text-[10px] text-muted-foreground">{address.includes(":") ? "IPv6" : "IPv4"}</span>
                              </span>
                            ))}
                          </div>
                          {probe.dns.cnameChain && probe.dns.cnameChain.length > 0 && (
                            <p className="mt-2 break-all text-muted-foreground">CNAME 链：{probe.dns.cnameChain.join(" → ")}</p>
                          )}
                          {(probe.dns.records?.length ?? 0) > 0 && (
                            <div className="mt-2 space-y-1">
                              {probe.dns.records!.map((record, index) => (
                                <div key={`${record.recordType}-${record.name}-${record.value}-${index}`} className="flex flex-wrap items-baseline gap-1.5">
                                  <span className="rounded bg-muted px-1 py-0.5 text-[10px] font-medium">{record.recordType}</span>
                                  <span className="min-w-0 break-all font-mono text-[11px]">{record.value}</span>
                                  {record.ttl != null && <span className="text-[10px] text-muted-foreground">TTL {record.ttl}s</span>}
                                </div>
                              ))}
                            </div>
                          )}
                          {probe.dns.message && <p className="mt-2 text-[11px] text-warning">{probe.dns.message}</p>}
                        </>
                      ) : (
                        <p className="mt-2 text-[11px] text-danger">{probe.dns.message || "DNS 解析失败"}</p>
                      )}
                    </>
                  )}
                </div>
                <div className="rounded-xl border border-border bg-panel-subtle p-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold">TLS 证书</h3>
                    {probe.https.tls && !probe.https.tls.skipped && probe.https.tls.daysRemaining != null && (
                      <span className={cn(
                        "text-[11px] tabular-nums",
                        probe.https.tls.daysRemaining <= 0 ? "text-danger" : probe.https.tls.daysRemaining < 30 ? "text-warning" : "text-muted-foreground",
                      )}>
                        {probe.https.tls.daysRemaining <= 0 ? "已过期" : `剩余 ${probe.https.tls.daysRemaining} 天`}
                      </span>
                    )}
                  </div>
                  {probe.https.tls?.skipped ? (
                    <p className="mt-2 text-[11px] text-muted-foreground">已跳过 TLS 证书检测</p>
                  ) : probe.https.tls && (probe.https.tls.subject || probe.https.tls.issuer || probe.https.tls.validTo) ? (
                    <dl className="mt-2 space-y-1 text-[11px]">
                      {(probe.https.tls.protocol || probe.https.tls.cipher) && (
                        <div className="flex flex-wrap gap-1.5">
                          {probe.https.tls.protocol && <span className="rounded bg-muted px-1.5 py-0.5 text-[10px]">{probe.https.tls.protocol}</span>}
                          {probe.https.tls.cipher && <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px]">{probe.https.tls.cipher}</span>}
                        </div>
                      )}
                      {probe.https.tls.subject && <div className="flex gap-2"><dt className="shrink-0 text-muted-foreground">主题</dt><dd className="min-w-0 break-all">{probe.https.tls.subject}</dd></div>}
                      {probe.https.tls.issuer && <div className="flex gap-2"><dt className="shrink-0 text-muted-foreground">颁发者</dt><dd className="min-w-0 break-all">{probe.https.tls.issuer}</dd></div>}
                      {probe.https.tls.validTo && <div className="flex gap-2"><dt className="shrink-0 text-muted-foreground">有效期至</dt><dd className="min-w-0 break-all">{probe.https.tls.validTo}</dd></div>}
                      {probe.https.tls.verifyOk === false && <p className="text-danger">{probe.https.tls.message || "证书校验未通过"}</p>}
                      {probe.https.tls.sans && probe.https.tls.sans.length > 0 && (
                        <div className="flex gap-2">
                          <dt className="shrink-0 text-muted-foreground">SAN</dt>
                          <dd className="min-w-0 break-all">
                            {probe.https.tls.sans.join("、")}
                            {probe.https.tls.sanMatch != null && (
                              <span className={cn("ml-1.5 rounded px-1 py-0.5 text-[10px]", probe.https.tls.sanMatch ? "bg-success-soft text-success" : "bg-danger-soft text-danger")}>
                                {probe.https.tls.sanMatch ? "匹配" : "不匹配"}
                              </span>
                            )}
                          </dd>
                        </div>
                      )}
                      {probe.https.tls.chain && probe.https.tls.chain.length > 0 && (
                        <details className="pt-0.5">
                          <summary className="cursor-pointer text-muted-foreground">证书链（{probe.https.tls.chain.length}）</summary>
                          <div className="mt-1 space-y-1">
                            {probe.https.tls.chain.map((cert, index) => (
                              <p key={index} className="break-all text-muted-foreground">
                                {index + 1}. {cert.subject || "—"} ← {cert.issuer || "—"}
                              </p>
                            ))}
                          </div>
                        </details>
                      )}
                    </dl>
                  ) : (
                    <p className="mt-2 text-[11px] text-muted-foreground">{probe.https.tls?.message || "未获取到 TLS 证书信息"}</p>
                  )}
                </div>
                <div className="rounded-xl border border-border bg-panel-subtle p-3">
                  <h3 className="text-xs font-semibold">HTTP / HTTPS 详情</h3>
                  <div className="mt-2 space-y-2 text-[11px]">
                    {(["http", "https"] as const).map((scheme) => {
                      const item = probe[scheme];
                      return (
                        <div key={scheme} className="rounded-lg border border-border bg-panel px-2.5 py-2">
                          <p className="flex flex-wrap items-center gap-1.5 font-medium">
                            <span className="uppercase">{scheme}{probePort ? ` :${probePort}` : ""}</span>
                            {item.skipped ? (
                              <span className="text-muted-foreground">已跳过</span>
                            ) : (
                              <span className={item.reachable ? "text-success" : "text-danger"}>{item.reachable ? String(item.status ?? "可达") : "不可达"}</span>
                            )}
                            {item.httpVersion && <span className="font-normal text-muted-foreground">{item.httpVersion}</span>}
                            {item.server && <span className="font-normal text-muted-foreground">Server: {item.server}</span>}
                          </p>
                          {item.skipped ? null : item.reachable ? (
                            <>
                              {item.title && <p className="mt-0.5 truncate text-muted-foreground" title={item.title}>标题：{item.title}</p>}
                              {item.contentType && <p className="mt-0.5 truncate text-muted-foreground" title={item.contentType}>Content-Type: {item.contentType}</p>}
                              {item.remoteIp && <p className="mt-0.5 text-muted-foreground">远端 IP：{item.remoteIp}</p>}
                              {item.finalUrl && <p className="mt-0.5 break-all text-muted-foreground">最终地址：{item.finalUrl}</p>}
                              {item.timings && (
                                <p className="mt-0.5 break-words text-muted-foreground">
                                  分阶段：DNS {item.timings.dnsMs != null ? `${item.timings.dnsMs.toFixed(2)} ms` : "—"} · TCP {item.timings.tcpMs != null ? `${item.timings.tcpMs.toFixed(2)} ms` : "—"} · TLS {item.timings.tlsMs != null ? `${item.timings.tlsMs.toFixed(2)} ms` : "—"} · TTFB {item.timings.ttfbMs != null ? `${item.timings.ttfbMs.toFixed(2)} ms` : "—"} · 总计 {item.timings.totalMs != null ? `${item.timings.totalMs.toFixed(2)} ms` : "—"}
                                </p>
                              )}
                              {item.stats && (
                                <p className="mt-0.5 text-muted-foreground">
                                  采样 {item.stats.samples} 次 · 最小 {item.stats.minMs?.toFixed(2) ?? "—"} / 平均 {item.stats.avgMs?.toFixed(2) ?? "—"} / 最大 {item.stats.maxMs?.toFixed(2) ?? "—"} ms{item.stats.jitterMs != null ? ` · 抖动 ${item.stats.jitterMs.toFixed(2)} ms` : ""}
                                </p>
                              )}
                              {item.redirects.length > 0 && (
                                <div className="mt-1 space-y-0.5">
                                  <p className="text-muted-foreground">重定向（{item.redirects.length} 次）</p>
                                  {item.redirects.map((hop, index) => (
                                    <p key={`${hop.url}-${index}`} className="break-all text-muted-foreground">{hop.status} {hop.url}{hop.location ? ` → ${hop.location}` : ""}</p>
                                  ))}
                                </div>
                              )}
                              {(item.headers?.length ?? 0) > 0 && (
                                <details className="mt-1">
                                  <summary className="cursor-pointer text-muted-foreground">响应头（{item.headers!.length}）</summary>
                                  <div className="mt-1 space-y-0.5">
                                    {item.headers!.map((header, index) => (
                                      <p key={`${header.name}-${index}`} className="break-all font-mono text-[10px] text-muted-foreground">{header.name}: {header.value}</p>
                                    ))}
                                  </div>
                                </details>
                              )}
                            </>
                          ) : (
                            <>
                              {item.message && <p className="mt-0.5 break-all text-danger">{item.message}</p>}
                              {item.finalUrl && <p className="mt-0.5 break-all text-muted-foreground">最终地址：{item.finalUrl}</p>}
                            </>
                          )}
                        </div>
                      );
                    })}
                    {httpMethod === "HEAD" && <p className="text-muted-foreground">HEAD 请求不读取响应体，页面标题与部分响应头可能为空。</p>}
                  </div>
                </div>
              </div>
              {probe.dualStack && (
                <div className="rounded-xl border border-border bg-panel p-3">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold">双栈对比</h3>
                    <span className="text-[10px] text-muted-foreground">IPv4 与 IPv6 分别检测 TCP / HTTP / HTTPS</span>
                  </div>
                  <div className="grid gap-2 @min-[640px]:grid-cols-2">
                    {[probe.dualStack.ipv4, probe.dualStack.ipv6].filter(Boolean).map((family) => family && (
                      <div key={family.family} className="rounded-lg border border-border bg-panel-subtle px-3 py-2 text-[11px]">
                        <p className="flex flex-wrap items-center gap-2 font-medium">
                          <span>{family.family}</span>
                          <span className="font-mono text-muted-foreground">{family.address}</span>
                        </p>
                        <div className="mt-1 grid gap-x-3 gap-y-0.5 text-muted-foreground @min-[420px]:grid-cols-2">
                          <span>TCP：<span className="text-foreground tabular-nums">{endpointValue(family.tcpPort ?? family.tcp443)}</span></span>
                          <span>HTTPS：<span className="text-foreground tabular-nums">{endpointValue(family.https, "status")}</span>（{endpointDetail(family.https, "status")}）</span>
                          <span>HTTP：<span className="text-foreground tabular-nums">{endpointValue(family.http, "status")}</span>（{endpointDetail(family.http, "status")}）</span>
                          {family.icmp && (
                            <span>ICMP：<span className="text-foreground tabular-nums">{family.icmp.received > 0 && family.icmp.avgMs != null ? `${family.icmp.avgMs.toFixed(2)} ms` : "无响应"}</span></span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              <div className="grid gap-3 @min-[760px]:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
                <div className="rounded-xl border border-border bg-panel p-3">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold">本机端口</h3>
                    <div className="flex flex-wrap items-center gap-2 text-[10px] text-muted-foreground">
                      <span className="inline-flex items-center gap-1"><span className="size-1.5 rounded-full bg-success" />&lt;80ms</span>
                      <span className="inline-flex items-center gap-1"><span className="size-1.5 rounded-full bg-emerald-500" />&lt;160ms</span>
                      <span className="inline-flex items-center gap-1"><span className="size-1.5 rounded-full bg-warning" />&lt;300ms</span>
                      <span className="inline-flex items-center gap-1"><span className="size-1.5 rounded-full bg-danger" />更慢或不通</span>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2 @min-[520px]:grid-cols-3">
                    <PortResultCard label="Ping" endpoint={probe.ping} />
                    <PortResultCard label="TCP 80" endpoint={probe.tcp80} />
                    <PortResultCard label="TCP 443" endpoint={probe.tcp443} />
                    <PortResultCard label={probePort ? `HTTP :${probePort}` : "HTTP"} endpoint={probe.http} kind="status" />
                    <PortResultCard label={probePort ? `HTTPS :${probePort}` : "HTTPS"} endpoint={probe.https} kind="status" />
                  </div>
                </div>
                <div className="rounded-xl border border-border bg-panel p-3">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold">公网端口</h3>
                    <span className="text-[10px] text-muted-foreground">本机 TCP 连接目标端口；非 80/443 时也用于 HTTP/HTTPS 与 TLS</span>
                  </div>
                  {probePorts.length > 0 ? (
                    <div className="grid gap-2 @min-[420px]:grid-cols-2">
                      {probePorts.map((item) => (
                        <PortResultCard key={item.port} label={`TCP ${item.port}`} endpoint={item.endpoint} />
                      ))}
                      <div className="rounded-xl border border-border bg-panel-subtle px-3 py-2.5 text-[11px] text-muted-foreground">
                        <p className="font-medium text-foreground">检测目标</p>
                        <p className="mt-1 break-all font-mono">
                          {probe.host.includes(":") && !probe.host.startsWith("[") ? `[${probe.host}]` : probe.host}:{probePorts.map((item) => item.port).join(", ")}
                          {probe.path && probe.path !== "/" ? probe.path : ""}
                        </p>
                        <p className="mt-1">TCP 卡片表示本机到各端口的握手连通性；非 80/443 的第一个端口同时用于 HTTP/HTTPS 与 TLS 探测。</p>
                      </div>
                    </div>
                  ) : (
                    <p className="rounded-xl border border-dashed border-border bg-panel-subtle px-3 py-6 text-center text-[11px] text-muted-foreground">填写公网端口并开始检测后显示</p>
                  )}
                  <div className="mt-3 overflow-hidden rounded-lg border border-border">
                    <table className="w-full text-left text-[11px]">
                      <thead className="bg-panel-subtle text-muted-foreground">
                        <tr><th className="px-3 py-2 font-medium">80 和 443</th><th className="px-3 py-2 font-medium">80</th><th className="px-3 py-2 font-medium">443</th></tr>
                      </thead>
                      <tbody>
                        <tr className="border-t border-border">
                          <td className="px-3 py-2">本机</td>
                          <td className={cn("px-3 py-2 font-mono tabular-nums", probe.tcp80.reachable ? latencyTone(probe.tcp80.latencyMs) : "text-danger")}>{probe.tcp80.reachable ? endpointValue(probe.tcp80) : "不通"}</td>
                          <td className={cn("px-3 py-2 font-mono tabular-nums", probe.tcp443.reachable ? latencyTone(probe.tcp443.latencyMs) : "text-danger")}>{probe.tcp443.reachable ? endpointValue(probe.tcp443) : "不通"}</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            </>
          )}
          <p className="text-[11px] leading-5 text-muted-foreground">说明：本检测仅从当前设备发起 TCP 握手与 HTTP/HTTPS 请求，不提供远程多地节点或出口风险评分；TLS 证书使用内置根证书校验（Mozilla CA），所有探测均直连目标，不经过系统代理。</p>
          </>)}
        </section>

        <NetworkCheckHistoryPanel
          entries={history}
          onView={viewHistory}
          onRetest={retestHistory}
          onRemove={removeHistory}
          onClear={clearHistory}
          collapsed={collapsed.checkHistory}
          onToggleCollapse={() => toggleSection("checkHistory")}
        />

      </div>
    </div>
  );
}
