import type { ProbeEndpoint, ProbeOptions, TargetProbe } from "@/features/toolbox/speed-test/speed-test-api";

export interface NetworkCheckHistoryEntry {
  id: string;
  at: number;
  probe: TargetProbe;
  options?: ProbeOptions;
  omittedQuery?: boolean;
  diagnosis: string | null;
  comparison: string[];
}

// Persist only reproducible, non-secret URL parts. Old entries go through this path too.
export function cleanUrl(raw:string){
  return raw.split(/[?#]/,1)[0].replace(/^(https?:\/\/|\/\/)[^/]*@/i,"$1");
}

export function safeProbe(probe:TargetProbe):TargetProbe{
  const http=(value:TargetProbe["http"])=>({
    ...value,
    finalUrl:value.finalUrl?cleanUrl(value.finalUrl):null,
    redirects:(value.redirects??[]).map(hop=>({...hop,url:cleanUrl(hop.url),location:hop.location?cleanUrl(hop.location):null})),
    headers:(value.headers??[]).filter(h=>/^(content-type|content-length|date|server|strict-transport-security|cache-control|content-encoding|accept-ranges|x-frame-options|x-content-type-options)$/i.test(h.name)),
  });
  return {...probe,path:cleanUrl(probe.path||"/"),http:http(probe.http),https:http(probe.https)};
}

export function historyTarget(probe:TargetProbe){
  const host=probe.host.includes(":")?"["+probe.host+"]":probe.host;
  return (probe.scheme?probe.scheme+"://":"")+host+(probe.path==="/"?"":cleanUrl(probe.path));
}

function cleanEntry(entry:NetworkCheckHistoryEntry){
  return {...entry,omittedQuery:entry.omittedQuery||entry.probe.path?.includes("?"),probe:safeProbe(entry.probe)};
}

export const checkHistoryKey = "ybox.network-check-history";
export const MAX_CHECK_HISTORY = 20;

export function loadCheckHistory(): NetworkCheckHistoryEntry[] {
  try {
    const raw = localStorage.getItem(checkHistoryKey);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is NetworkCheckHistoryEntry => {
        if (!item || typeof item !== "object") return false;
        const entry = item as Partial<NetworkCheckHistoryEntry>;
        return (
          typeof entry.id === "string" &&
          typeof entry.at === "number" &&
          Boolean(entry.probe) &&
          typeof entry.probe === "object" &&
          typeof entry.probe?.host === "string" && !!entry.probe.http && !!entry.probe.https && !!entry.probe.dns && !!entry.probe.ping && !!entry.probe.icmp
        );
      })
      .map((entry) => ({
        id: entry.id,
        at: entry.at,
        probe: entry.probe,
        options: entry.options,
        omittedQuery: entry.omittedQuery,
        diagnosis: typeof entry.diagnosis === "string" ? entry.diagnosis : null,
        comparison: Array.isArray(entry.comparison)
          ? entry.comparison.filter((line): line is string => typeof line === "string")
          : [],
      }))
      .slice(0, MAX_CHECK_HISTORY).map(cleanEntry);
  } catch {
    return [];
  }
}

export function saveCheckHistory(entries: NetworkCheckHistoryEntry[]) {
  try {
    localStorage.setItem(checkHistoryKey, JSON.stringify(entries.slice(0, MAX_CHECK_HISTORY).map(cleanEntry)));
  } catch {
    // 忽略本地存储不可用的情况
  }
}

export function addCheckHistory(
  entries: NetworkCheckHistoryEntry[],
  entry: NetworkCheckHistoryEntry,
): NetworkCheckHistoryEntry[] {
  return [cleanEntry(entry), ...entries.filter((item) => item.id !== entry.id)].slice(0, MAX_CHECK_HISTORY);
}

export function checkPortList(probe: Pick<TargetProbe, "customPorts" | "customPortNumber" | "customPort">): number[] {
  if (probe.customPorts && probe.customPorts.length > 0) return probe.customPorts.map((item) => item.port);
  if (probe.customPortNumber != null && probe.customPort) return [probe.customPortNumber];
  return [];
}

export function checkTargetLabel(
  probe: Pick<TargetProbe, "host" | "path" | "customPorts" | "customPortNumber" | "customPort">,
) {
  const host = probe.host.includes(":") && !probe.host.startsWith("[") ? `[${probe.host}]` : probe.host;
  const ports = checkPortList(probe);
  const portText = ports.length ? `:${ports.join(",")}` : "";
  const path = probe.path && probe.path !== "/" ? probe.path : "";
  return `${host}${portText}${path}`;
}

function slugPart(value: string) {
  return (
    value
      .replace(/[^a-z0-9._-]+/gi, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 40) || "root"
  );
}

export function exportFilename(probe: TargetProbe, extension: "json" | "md") {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  const host = slugPart(probe.host);
  const ports = checkPortList(probe);
  const portPart = ports.length ? `-${ports.join("_")}` : "";
  const pathPart = probe.path && probe.path !== "/" ? `-${slugPart(cleanUrl(probe.path))}` : "";
  return `ybox-network-check-${host}${portPart}${pathPart}-${stamp}.${extension}`;
}

export function isPrivateTarget(host: string) {
  const value = host.trim().replace(/^\[|\]$/g, "").toLowerCase();
  if (!value) return false;
  if (
    value === "localhost" ||
    value.endsWith(".localhost") ||
    value.endsWith(".local") ||
    value.endsWith(".lan") ||
    value.endsWith(".internal") ||
    value.endsWith(".home.arpa")
  ) {
    return true;
  }
  const v4 = value.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (value === "::1" || value === "::") return true;
  if (/^f[cd][0-9a-f]{0,2}:/.test(value)) return true;
  if (/^fe[89ab][0-9a-f]?:/.test(value)) return true;
  if (!value.includes(".") && !value.includes(":")) return true;
  return false;
}

export function buildTargetUrl(probe: TargetProbe) {
  const scheme = probe.scheme ?? (probe.https.reachable ? "https" : probe.http.reachable ? "http" : "https");
  const host = probe.host.includes(":") && !probe.host.startsWith("[") ? `[${probe.host}]` : probe.host;
  const ports = checkPortList(probe);
  const port = ports.find((value) => value !== 80 && value !== 443);
  const portText = port ? `:${port}` : "";
  const path = probe.path && probe.path !== "/" ? probe.path : "/";
  return `${scheme}://${host}${portText}${path}`;
}

function quoteArg(value: string) {
  return /^[A-Za-z0-9_./:=@-]+$/.test(value) ? value : `"${value.replace(/"/g, '\\"')}"`;
}

export function buildCurlCommand(
  probe: TargetProbe,
  options?: { method?: string; timeoutMs?: number; hostHeader?: string | null; sni?: string | null },
) {
  const scheme = probe.scheme ?? (probe.https.reachable ? "https" : probe.http.reachable ? "http" : "https");
  const ports = checkPortList(probe);
  const port = ports.find((value) => value !== 80 && value !== 443);
  const portNumber = port ?? (scheme === "https" ? 443 : 80);
  const portText = port ? `:${port}` : "";
  const path = probe.path && probe.path !== "/" ? probe.path : "/";
  const sni = options?.sni?.trim();
  const urlHost = sni || (probe.host.includes(":") ? "["+probe.host+"]" : probe.host);
  const url = `${scheme}://${urlHost}${portText}${path}`;
  const parts = ["curl", "-i", "-X", options?.method ?? "GET"];
  if (options?.timeoutMs) {
    parts.push("--max-time", String(Math.max(1, Math.round(options.timeoutMs / 1000))));
  }
  if (options?.hostHeader) parts.push("-H", quoteArg(`Host: ${options.hostHeader}`));
  if (sni && probe.probeIp) {
    parts.push("--resolve", quoteArg(`${sni}:${portNumber}:${probe.probeIp}`));
  }
  parts.push(quoteArg(url));
  return parts.join(" ");
}

function ms(value?: number | null) {
  return value != null ? `${value.toFixed(2)} ms` : "—";
}

function endpointText(endpoint?: ProbeEndpoint | null, kind: "latency" | "status" = "latency") {
  if (!endpoint) return "—";
  if (endpoint.skipped) return "已跳过";
  if (!endpoint.reachable) return endpoint.message ? `不可达（${endpoint.message}）` : "不可达";
  if (kind === "status") {
    const status = endpoint.status != null ? String(endpoint.status) : "可达";
    return endpoint.latencyMs != null ? `${status}（${ms(endpoint.latencyMs)}）` : status;
  }
  return endpoint.latencyMs != null ? ms(endpoint.latencyMs) : "可达";
}

function cell(value: string) {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

export function probeToMarkdown(entry: NetworkCheckHistoryEntry) {
  const { probe, diagnosis, comparison } = cleanEntry(entry);
  const lines: string[] = [];
  lines.push("# YBox 网络检测报告", "");
  lines.push(`- 目标：${checkTargetLabel(probe)}`);
  lines.push(`- 检测时间：${new Date(entry.at).toLocaleString("zh-CN", { hour12: false })}`);
  lines.push(`- 实际探测 IP：${probe.probeIp || "—"}`);
  lines.push(`- 本机 Ping（TCP 握手）：${endpointText(probe.ping)}`);
  lines.push(
    `- ICMP Ping：${probe.icmp.skipped ? "已跳过" : probe.icmp.available ? (probe.icmp.received > 0 && probe.icmp.avgMs != null ? `${probe.icmp.avgMs.toFixed(2)} ms` : probe.icmp.message || "无响应") : probe.icmp.message || "不可用"}`,
  );
  if (probe.icmp.available) {
    lines.push(
      `- ICMP 统计：发送 ${probe.icmp.sent} / 收到 ${probe.icmp.received}，丢包 ${probe.icmp.packetLossPercent ?? 0}%，最小 ${ms(probe.icmp.minMs)}，平均 ${ms(probe.icmp.avgMs)}，最大 ${ms(probe.icmp.maxMs)}，抖动 ${ms(probe.icmp.jitterMs)}${probe.icmp.targetIp ? `，目标 IP ${probe.icmp.targetIp}` : ""}`,
    );
  }
  lines.push(`- TCP 80：${endpointText(probe.tcp80)}`);
  lines.push(`- TCP 443：${endpointText(probe.tcp443)}`);
  const customPorts =
    probe.customPorts && probe.customPorts.length > 0
      ? probe.customPorts
      : probe.customPortNumber != null && probe.customPort
        ? [{ port: probe.customPortNumber, endpoint: probe.customPort }]
        : [];
  for (const item of customPorts) {
    lines.push(`- TCP ${item.port}：${endpointText(item.endpoint)}`);
  }
  if (diagnosis) lines.push(`- 诊断建议：${diagnosis}`);
  if (comparison.length > 0) lines.push(`- 与上次检测对比：${comparison.join("；")}`);
  lines.push("");

  lines.push("## DNS", "");
  lines.push(`- 服务器：${probe.dns.server || "—"}`);
  if (probe.dns.skipped) {
    lines.push("- 已跳过 DNS 检测");
  } else {
    lines.push(`- 地址：${probe.dns.addresses.length ? probe.dns.addresses.join("、") : "—"}`);
    if (probe.dns.cnameChain && probe.dns.cnameChain.length > 0) {
      lines.push(`- CNAME 链：${probe.dns.cnameChain.join(" → ")}`);
    }
    if (probe.dns.message) lines.push(`- 提示：${probe.dns.message}`);
    const records = probe.dns.records ?? [];
    if (records.length > 0) {
      lines.push("", "| 类型 | 名称 | 值 | TTL |", "| --- | --- | --- | --- |");
      for (const record of records) {
        lines.push(
          `| ${cell(record.recordType)} | ${cell(record.name)} | ${cell(record.value)} | ${record.ttl != null ? `${record.ttl}s` : "—"} |`,
        );
      }
    }
  }
  lines.push("");

  for (const scheme of ["http", "https"] as const) {
    const item = probe[scheme];
    lines.push(`## ${scheme.toUpperCase()}`, "");
    if (item.skipped) {
      lines.push("- 已跳过");
    } else if (!item.reachable) {
      lines.push(`- 不可达：${item.message || "未知原因"}`);
    } else {
      lines.push(`- 状态：${item.status ?? "可达"}（${ms(item.latencyMs)}）`);
      lines.push(`- HTTP 版本：${item.httpVersion || "—"}`);
      if (item.title) lines.push(`- 页面标题：${item.title}`);
      lines.push(`- 最终地址：${item.finalUrl || "—"}`);
      if (item.server) lines.push(`- Server：${item.server}`);
      if (item.contentType) lines.push(`- Content-Type：${item.contentType}`);
      if (item.remoteIp) lines.push(`- 远端 IP：${item.remoteIp}`);
      if (item.timings) {
        lines.push(
          `- 分阶段耗时：DNS ${ms(item.timings.dnsMs)}，TCP ${ms(item.timings.tcpMs)}，TLS ${ms(item.timings.tlsMs)}，TTFB ${ms(item.timings.ttfbMs)}，总计 ${ms(item.timings.totalMs)}`,
        );
      }
      if (item.stats) {
        lines.push(
          `- 多采样：${item.stats.samples} 次，最小 ${ms(item.stats.minMs)}，平均 ${ms(item.stats.avgMs)}，最大 ${ms(item.stats.maxMs)}，抖动 ${ms(item.stats.jitterMs)}`,
        );
      }
      if (item.redirects.length > 0) {
        lines.push(
          `- 重定向：${item.redirects.map((hop) => `${hop.status} ${hop.url}${hop.location ? ` → ${hop.location}` : ""}`).join("；")}`,
        );
      }
      const headers = item.headers ?? [];
      if (headers.length > 0) {
        lines.push("", "| 响应头 | 值 |", "| --- | --- |");
        for (const header of headers) {
          lines.push(`| ${cell(header.name)} | ${cell(header.value)} |`);
        }
      }
    }
    lines.push("");
  }

  const tls = probe.https.tls;
  lines.push("## TLS 证书", "");
  if (!tls) {
    lines.push("- 未获取");
  } else if (tls.skipped) {
    lines.push("- 已跳过 TLS 证书检测");
  } else if (!tls.subject && !tls.issuer && !tls.validTo) {
    lines.push(`- ${tls.message || "未获取到 TLS 证书信息"}`);
  } else {
    lines.push(`- 协议：${tls.protocol || "—"}`);
    lines.push(`- 加密套件：${tls.cipher || "—"}`);
    lines.push(`- 主题：${tls.subject || "—"}`);
    lines.push(`- 颁发者：${tls.issuer || "—"}`);
    lines.push(`- 有效期至：${tls.validTo || "—"}${tls.daysRemaining != null ? `（剩余 ${tls.daysRemaining} 天）` : ""}`);
    lines.push(`- 校验结果：${tls.verifyOk == null ? "—" : tls.verifyOk ? "通过" : "未通过"}`);
    if (tls.message) lines.push(`- 说明：${tls.message}`);
    if (tls.sans && tls.sans.length > 0) {
      lines.push(`- SAN：${tls.sans.join("、")}${tls.sanMatch != null ? `（${tls.sanMatch ? "匹配" : "不匹配"}）` : ""}`);
    }
    if (tls.chain && tls.chain.length > 0) {
      lines.push("- 证书链：");
      for (const cert of tls.chain) {
        lines.push(`  - ${cert.subject || "—"}（颁发者：${cert.issuer || "—"}${cert.validTo ? `，有效期至 ${cert.validTo}` : ""}）`);
      }
    }
  }
  lines.push("");

  if (probe.dualStack) {
    lines.push("## 双栈对比", "");
    lines.push("| 协议 | 地址 | TCP | HTTP | HTTPS | ICMP |", "| --- | --- | --- | --- | --- | --- |");
    for (const family of [probe.dualStack.ipv4, probe.dualStack.ipv6]) {
      if (!family) continue;
      const tcpEndpoint = family.tcpPort ?? family.tcp443;
      lines.push(
        `| ${cell(family.family)} | ${cell(family.address)} | ${cell(endpointText(tcpEndpoint))} | ${cell(endpointText(family.http, "status"))} | ${cell(endpointText(family.https, "status"))} | ${cell(family.icmp ? (family.icmp.received > 0 ? ms(family.icmp.avgMs) : "无响应") : "—")} |`,
      );
    }
    lines.push("");
  }

  return lines.join("\n").trimEnd() + "\n";
}

export function currentProbeOptionsSummary(options: Partial<ProbeOptions>) {
  const checks = options.checks?.length ? options.checks.join(",") : "all";
  return `${options.method ?? "GET"} · 超时 ${Math.round((options.timeoutMs ?? 6000) / 1000)}s · ${options.ipFamily ?? "auto"} · 采样 ${options.samples ?? 1} · 检测项 ${checks}`;
}
