import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { toast } from "sonner";
import { readMonitors, writeMonitors } from "@/features/operations/saved-records";
import { errorMessage } from "@/lib/utils";
import { downloadTextFile } from "@/features/toolbox/speed-test/speed-test-history";
import {
  networkCheckApi,
  type ProbeOptions,
  type ProbeProgressEvent,
  type TargetProbe,
} from "@/features/toolbox/speed-test/speed-test-api";
import {
  addCheckHistory,
  buildCurlCommand,
  buildTargetUrl,
  checkPortList,
  checkTargetLabel,
  cleanUrl,
  exportFilename,
  historyTarget,
  isPrivateTarget,
  loadCheckHistory,
  probeToMarkdown,
  safeProbe,
  saveCheckHistory,
  type NetworkCheckHistoryEntry,
} from "./network-check-history";
import {
  allCheckIds,
  comparisonLines,
  customPortList,
  embeddedPath,
  embeddedPort,
  endpointDetail,
  endpointValue,
  loadLastProbes,
  loadRecentProbes,
  normalizeRecentProbes,
  parsePorts,
  probeDiagnosis,
  probeSeverity,
  probeSummary,
  recentKey,
  saveLastProbes,
  saveRecentProbes,
  targetToRecent,
  type CheckId,
  type LastProbeSummary,
  type RecentProbe,
} from "./probe-model";

export function useNetworkProbe(native: boolean) {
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
  const [recentProbes, setRecentProbes] = useState<RecentProbe[]>(() => loadRecentProbes());
  const [probeComparison, setProbeComparison] = useState<{ previous: LastProbeSummary; current: LastProbeSummary } | null>(null);
  const probeRequestId = useRef(0);
  const probeRunIdRef = useRef<string | null>(null);
  const probeUnlistenRef = useRef<(() => void) | null>(null);
  const lastRequestRef = useRef<{ host: string; ports: number[]; options: ProbeOptions } | null>(null);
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
    probeRequestId.current += 1;
    probeUnlistenRef.current?.();
    probeUnlistenRef.current = null;
  }, []);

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

  async function joinMonitor() {
    if (!probe) return;
    const url = buildTargetUrl(safeProbe(probe));
    const allowPrivate = isPrivateTarget(probe.host);
    try {
      const list = readMonitors();
      if (list.some((item) => item.url === url)) {
        toast.info("该地址已在网页监控中");
        return;
      }
      const stored = await writeMonitors([...list, { id: crypto.randomUUID(), url, allowPrivate }]);
      if (!stored) throw new Error("监控地址无法保存到本机。");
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

  return {
    target, setTarget, targetPort, setTargetPort, probing, probe, probeError, probeNotice,
    timeoutMs, setTimeoutMs, httpMethod, setHttpMethod, ipFamily, setIpFamily, dnsServer, setDnsServer,
    customDns, setCustomDns, recordType, setRecordType, sampleCount, setSampleCount,
    checks, setChecks, hostHeader, setHostHeader, sni, setSni, advancedOpen, setAdvancedOpen,
    probeStages, history, recentProbes, probeComparison,
    runProbe, cancelProbe, reprobe, canReprobe: lastRequestRef.current !== null,
    togglePinRecent, removeRecent, clearPinned, clearRecent,
    copyProbe, copyCurl, openTarget, joinMonitor, exportReport, viewHistory, retestHistory,
    removeHistory, clearHistory,
    diagnosis, comparison, severity, detectedPort, detectedPath, probePorts, probePort, progressStages,
  };
}
