import { readAppSection, writeAppSection } from "@/services/app-storage";
import type { ProbeEndpoint, TargetProbe } from "../speed-test/speed-test-api";
import { cleanUrl } from "./network-check-history";

export const probePresets = ["example.com", "baidu.com", "github.com", "cloudflare.com"];

export function embeddedPort(value: string): number | undefined {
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

export function embeddedPath(value: string): string | undefined {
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


export const allCheckIds = ["dns", "icmp", "tcp", "http", "tls"] as const;
export type CheckId = (typeof allCheckIds)[number];
export const probeStageLabels: Record<string, string> = {
  dns: "DNS",
  icmp: "ICMP",
  tcp: "TCP",
  http: "HTTP/HTTPS",
  tls: "TLS",
  dual: "双栈",
};

export function parsePorts(text: string): { ports: number[]; error?: string } {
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

export function targetToRecent(input: string, portText: string): RecentProbe | null {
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

export interface RecentProbe {
  scheme?: TargetProbe['scheme'];
  host: string;
  port?: number;
  path?: string;
  pinned?: boolean;
}

export function recentKey(item: RecentProbe) {
  return `${(item.scheme??"")+"|"+item.host.toLowerCase()}|${item.port ?? ""}|${item.path && item.path !== "/" ? item.path : "/"}`;
}

export function recentTarget(item: RecentProbe) {
  const host = item.host.includes(":") && !item.host.startsWith("[") ? `[${item.host}]` : item.host;
  const port = item.port ? `:${item.port}` : "";
  const path = item.path && item.path !== "/" ? item.path : "";
  return (item.scheme ? item.scheme+"://" : "")+host+port+path;
}

export function normalizeRecentProbes(items: RecentProbe[]): RecentProbe[] {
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


export function loadRecentProbes(): RecentProbe[] {
  try {
    const parsed = readAppSection<unknown>("recent_probes", []);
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

export function saveRecentProbes(items: RecentProbe[]) {
  void writeAppSection("recent_probes", normalizeRecentProbes(items));
}

export interface LastProbeSummary {
  pingMs: number | null;
  httpsMs: number | null;
  httpsStatus: number | null;
  at: number;
}

export function loadLastProbes(): Record<string, LastProbeSummary> {
  try {
    const parsed = readAppSection<unknown>("last_probes", {});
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

export function saveLastProbes(map: Record<string, LastProbeSummary>) {
  void writeAppSection("last_probes", Object.fromEntries(Object.entries(map).filter(([key]) => !key.includes("?")).slice(-100)));
}


export function customPortList(probe: TargetProbe) {
  if (probe.customPorts && probe.customPorts.length > 0) return probe.customPorts;
  if (probe.customPortNumber != null && probe.customPort) {
    return [{ port: probe.customPortNumber, endpoint: probe.customPort }];
  }
  return [];
}

export function probeReachable(probe: TargetProbe) {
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

export function probeDiagnosis(probe: TargetProbe): string | null {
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

export function probeSeverity(probe: TargetProbe): "success" | "warning" | "danger" {
  if ((!probe.dns.resolved && !probe.dns.skipped) || !probeReachable(probe)) return "danger";
  if (probeDiagnosis(probe)) return "warning";
  if ([probe.http.status, probe.https.status].some((status) => status != null && status >= 400)) return "warning";
  return "success";
}


export function comparisonLines(comparison: { previous: LastProbeSummary; current: LastProbeSummary }) {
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


export function endpointValue(endpoint?: ProbeEndpoint | null, kind: "latency" | "status" = "latency") {
  if (!endpoint) return "—";
  if (!endpoint.reachable) return "—";
  if (kind === "status") return endpoint.status != null ? String(endpoint.status) : "可达";
  return endpoint.latencyMs != null ? `${endpoint.latencyMs.toFixed(2)} ms` : "可达";
}

export function endpointDetail(endpoint?: ProbeEndpoint | null, kind: "latency" | "status" = "latency") {
  if (!endpoint) return "等待检测";
  if (endpoint.skipped) return "已跳过";
  if (!endpoint.reachable) return endpoint.message || "不可达";
  if (kind === "status") return endpoint.latencyMs != null ? `${endpoint.latencyMs.toFixed(2)} ms` : "可达";
  return "TCP 可达";
}

export function latencyTone(ms?: number | null) {
  if (ms == null) return "text-muted-foreground";
  if (ms < 80) return "text-success";
  if (ms < 160) return "text-emerald-500";
  if (ms < 300) return "text-warning";
  return "text-danger";
}

export function probeSummary(probe: TargetProbe) {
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

