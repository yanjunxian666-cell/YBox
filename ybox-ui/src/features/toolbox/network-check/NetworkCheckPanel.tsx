import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  Gauge,
  LoaderCircle,
  Network,
  Plus,
  RefreshCw,
  Search,
  Square,
  Star,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/Button";
import { Input, Select } from "@/components/ui/Input";
import { cn } from "@/lib/utils";
import type { ProbeEndpoint } from "../speed-test/speed-test-api";
import { NetworkCheckHistoryPanel } from "./NetworkCheckHistoryPanel";
import { useNetworkProbe } from "./useNetworkProbe";
import {
  allCheckIds,
  endpointDetail,
  endpointValue,
  latencyTone,
  probePresets,
  probeStageLabels,
  probeSummary,
  recentKey,
  recentTarget,
  type RecentProbe,
} from "./probe-model";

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

export function NetworkCheckPanel({
  native,
  collapsed,
  onToggleSection,
  onStartSpeedTest,
}: {
  native: boolean;
  collapsed: Record<string, boolean>;
  onToggleSection: (id: string) => void;
  onStartSpeedTest: () => void;
}) {
  const {
    target, setTarget, targetPort, setTargetPort, probing, probe, probeError, probeNotice,
    timeoutMs, setTimeoutMs, httpMethod, setHttpMethod, ipFamily, setIpFamily, dnsServer, setDnsServer,
    customDns, setCustomDns, recordType, setRecordType, sampleCount, setSampleCount,
    checks, setChecks, hostHeader, setHostHeader, sni, setSni, advancedOpen, setAdvancedOpen,
    probeStages, history, recentProbes, probeComparison,
    runProbe, cancelProbe, reprobe, canReprobe,
    togglePinRecent, removeRecent, clearPinned, clearRecent,
    copyProbe, copyCurl, openTarget, joinMonitor, exportReport, viewHistory, retestHistory,
    removeHistory, clearHistory,
    diagnosis, comparison, severity, detectedPort, detectedPath, probePorts, probePort, progressStages,
  } = useNetworkProbe(native);

  const toggleSection = onToggleSection;
  const startWebSpeedTest = onStartSpeedTest;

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
    <>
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
                <Button variant="ghost" size="sm" onClick={reprobe} disabled={!canReprobe || probing}>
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
                      {probe.https.tls.subject && <div className="flex gap-2"><dt className="shrink-0 text-muted-foreground">证书主题</dt><dd className="min-w-0 break-all">{probe.https.tls.subject}</dd></div>}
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
    </>
  );
}
