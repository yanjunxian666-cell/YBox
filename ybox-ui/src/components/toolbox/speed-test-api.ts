import { Channel, invoke } from "@tauri-apps/api/core";
import { isTauri } from "../../services/tauri";

export type SpeedTestNode = "domestic" | "overseas" | "beijing" | "nanjing" | "wuhan" | "shenzhen" | "custom" | "auto";
export type RouteMode = "auto" | "proxy" | "system";
export interface SpeedPath { viaProxy: boolean; label: string }
export interface SpeedOptions {
  mode?: RouteMode;
  ipv6?: boolean;
  streams?: number;
  custom?: [string,string,string];
}

export interface LatencyResult {
  exit?: IpInfo | null;
  path?: SpeedPath | null;
  latencyMs: number;
  jitterMs: number;
  p95Ms?: number;
  samples: number;
}

export interface TransferResult {
  exit?: IpInfo | null;
  path?: SpeedPath | null;
  loaded?: LatencyResult | null;
  connections?: number;
  warmupBytes?: number;
  elapsedMs: number;
  mbps: number;
  bytes: number;
}

export type SpeedProgress = { runId: string } & (
  | { stage: "latency"; latencyMs: number; samples: number }
  | ({ stage: "download" | "upload" } & TransferResult)
);

export interface IpInfo {
  path?: SpeedPath | null;
  ip: string;
  family: "IPv4" | "IPv6";
  country: string | null;
  region: string | null;
  city: string | null;
  isp: string | null;
  timezone: string | null;
  source: string;
}

export interface ProbeEndpoint {
  reachable: boolean;
  latencyMs: number | null;
  status: number | null;
  message: string | null;
  skipped?: boolean;
}

export interface RedirectHop {
  url: string;
  status: number;
  location: string | null;
}

export interface CertSummary {
  subject: string | null;
  issuer: string | null;
  validTo: string | null;
}

export interface TlsInfo {
  subject: string | null;
  issuer: string | null;
  validFrom: string | null;
  validTo: string | null;
  daysRemaining: number | null;
  verifyOk: boolean | null;
  message: string | null;
  protocol?: string | null;
  cipher?: string | null;
  sans?: string[];
  sanMatch?: boolean | null;
  chain?: CertSummary[];
  handshakeMs?: number | null;
  skipped?: boolean;
}

export interface HttpHeader {
  name: string;
  value: string;
}

export interface HttpTimings {
  dnsMs: number | null;
  tcpMs: number | null;
  tlsMs: number | null;
  ttfbMs: number | null;
  totalMs: number | null;
}

export interface LatencyStats {
  samples: number;
  minMs: number | null;
  avgMs: number | null;
  maxMs: number | null;
  jitterMs: number | null;
}

export interface HttpProbe extends ProbeEndpoint {
  finalUrl: string | null;
  redirects: RedirectHop[];
  server: string | null;
  contentType: string | null;
  httpVersion: string | null;
  remoteIp?: string | null;
  title?: string | null;
  headers?: HttpHeader[];
  timings?: HttpTimings | null;
  stats?: LatencyStats | null;
  tls: TlsInfo | null;
}

export interface DnsRecord {
  recordType: string;
  name: string;
  value: string;
  ttl: number | null;
}

export interface DnsInfo {
  resolved: boolean;
  addresses: string[];
  latencyMs: number | null;
  message: string | null;
  server?: string | null;
  records?: DnsRecord[];
  cnameChain?: string[];
  usedTypes?: string[];
  skipped?: boolean;
}

export interface IcmpInfo {
  available: boolean;
  sent: number;
  received: number;
  packetLossPercent: number | null;
  minMs: number | null;
  avgMs: number | null;
  maxMs: number | null;
  message: string | null;
  jitterMs?: number | null;
  targetIp?: string | null;
  skipped?: boolean;
}

export interface CustomPortProbe {
  port: number;
  endpoint: ProbeEndpoint;
}

export interface FamilyProbe {
  family: string;
  address: string;
  tcp443: ProbeEndpoint;
  tcp80: ProbeEndpoint;
  tcpPort?: ProbeEndpoint | null;
  tcpPortNumber?: number | null;
  https: ProbeEndpoint;
  http: ProbeEndpoint;
  icmp?: IcmpInfo | null;
}

export interface DualStackInfo {
  ipv4: FamilyProbe | null;
  ipv6: FamilyProbe | null;
}

export interface ProbeOptions {
  timeoutMs: number;
  method: "GET" | "HEAD";
  ipFamily: "auto" | "ipv4" | "ipv6" | "both";
  dnsServer?: string | null;
  recordTypes?: string[] | null;
  samples?: number;
  checks?: string[];
  hostHeader?: string | null;
  sni?: string | null;
}

export interface TargetProbe {
  scheme?: "https" | "http" | null;
  host: string;
  path: string;
  probeIp?: string | null;
  dns: DnsInfo;
  icmp: IcmpInfo;
  ping: ProbeEndpoint;
  tcp80: ProbeEndpoint;
  tcp443: ProbeEndpoint;
  http: HttpProbe;
  https: HttpProbe;
  customPort: ProbeEndpoint | null;
  customPortNumber: number | null;
  customPorts?: CustomPortProbe[];
  dualStack?: DualStackInfo | null;
}

export interface ProbeProgressEvent {
  runId: string | null;
  stage: string;
  status: string;
  ok: boolean;
  message: string | null;
  elapsedMs: number | null;
}

function desktopInvoke<T>(command: string, args?: Record<string, unknown>) {
  if (!isTauri()) return Promise.reject(new Error("网络测速需要在 YBox 桌面应用中运行。"));
  return invoke<T>(command, args);
}

export interface Adapter {
  index: number;
  name: string;
  kind: string;
  addresses: string[];
  preferred: boolean;
  rx: number;
  tx: number;
  linkMbps: number | null;
  software?: boolean;
  transmitMbps?: number | null;
  wifi: { protocol?: string; mhz?: number | null; ssid: string; signal: number; channel: number | null } | null;
}
export interface EchoReply {
  seq: number;
  status: string;
  address: string | null;
  ms: number | null;
}
export interface AdapterDetails {
  gateway: string | null; gatewayMs: number | null; replies: number; dns: string[];
  proxy: boolean; pac: boolean; envProxy: boolean;
}
export interface DnsComparison { server: string; addresses: string[]; errors: string[]; ms: number }
export const liveApi = {
  details: (index:number) => desktopInvoke<AdapterDetails>("adapter_details",{index}),
  compare: (host:string) => desktopInvoke<DnsComparison[]>("compare_dns",{host}),
  adapters: () => desktopInvoke<Adapter[]>("network_adapters"),
  run: (host: string, trace: boolean, runId: string, receive: (reply: EchoReply) => void) => {
    const events = new Channel<EchoReply>();
    events.onmessage = receive;
    return desktopInvoke<void>("run_diagnostic", { host, trace, runId, events });
  },
  stop: (runId: string) => desktopInvoke<void>("stop_diagnostic", { runId }),
};

export const speedTestApi = {
  choose: (runId:string, source?:string, ipv6?:boolean, mode?:RouteMode) => desktopInvoke<SpeedTestNode>("wifi_speed_choose",{runId, source, ipv6, mode}),
  latency: (node: SpeedTestNode, runId: string, source?: string, options?: SpeedOptions) => desktopInvoke<LatencyResult>("wifi_speed_latency", { node, runId, source, options }),
  download: (node: SpeedTestNode, runId: string, lite: boolean, source?: string, options?: SpeedOptions) => desktopInvoke<TransferResult>("wifi_speed_download", { node, runId, lite, source, options }),
  upload: (node: SpeedTestNode, runId: string, lite: boolean, source?: string, options?: SpeedOptions) => desktopInvoke<TransferResult>("wifi_speed_upload", { node, runId, lite, source, options }),
  cancel: (runId: string) => desktopInvoke<void>("wifi_speed_cancel", { runId }),
  ipInfo: (mode:RouteMode = "auto", source?:string, ipv6?:boolean) => desktopInvoke<IpInfo>("lookup_ip_info", {mode, source, ipv6}),
  openMap: (query: string) => desktopInvoke<void>("open_ip_map", { query }),
};

export const networkCheckApi = {
  probe: (host: string, ports: number[] | undefined, options: ProbeOptions, runId?: string) =>
    desktopInvoke<TargetProbe>("probe_network_target", {
      runId: runId ?? null,
      host,
      port: null,
      ports: ports && ports.length ? ports : null,
      timeoutMs: options.timeoutMs,
      method: options.method,
      ipFamily: options.ipFamily,
      dnsServer: options.dnsServer ?? null,
      recordTypes: options.recordTypes ?? null,
      samples: options.samples ?? null,
      checks: options.checks ?? null,
      hostHeader: options.hostHeader ?? null,
      sni: options.sni ?? null,
    }),
  cancel: (runId: string) => desktopInvoke<void>("cancel_network_probe", { runId }),
  openTarget: (url: string) => desktopInvoke<void>("open_network_target", { url }),
};
