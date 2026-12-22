import { useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Gauge,
  Globe,
  LoaderCircle,
  Map,
  MapPin,
  Network,
  RefreshCw,
  Wifi,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Input";
import { cn, errorMessage } from "@/lib/utils";
import { speedTestApi, type IpInfo } from "./speed-test-api";
import type { SpeedTestController } from "./useSpeedTest";

export function SpeedExitPanel({
  test,
  native,
  collapsed,
  onToggleCollapse,
  onStartCurrentExit,
}: {
  test: SpeedTestController;
  native: boolean;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onStartCurrentExit: () => void;
}) {
  const { settings, running, stopping, state, metrics, rounds, finishedAt } = test;
  const [ipInfo, setIpInfo] = useState<IpInfo | null>(null);
  const [ipLoading, setIpLoading] = useState(native);
  const [ipError, setIpError] = useState("");
  const ipRequestId = useRef(0);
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

  return (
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
              <Button size="sm" disabled={!native || running || stopping || ipLoading} onClick={onStartCurrentExit}>
                <Gauge size={14} />测当前出口
              </Button>
              <button
                type="button"
                aria-label={`${collapsed ? "展开" : "折叠"}当前出口`}
                onClick={onToggleCollapse}
                className="grid size-7 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                {collapsed ? <ChevronRight className="size-4" /> : <ChevronDown className="size-4" />}
              </button>
            </div>
          </div>
          {!collapsed && <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
            {ipInfo?.path && <span className="rounded-md bg-muted px-2 py-1 font-medium text-foreground">{ipInfo.path.label}</span>}
            {exitChanged && <span className="font-medium text-warning">公网出口已变化</span>}
            {checkedAt && ipInfo && <span>{new Date(checkedAt).toLocaleTimeString("zh-CN",{hour12:false})} 已核实</span>}
            <span>{settings.mode === "proxy" ? "必须经过系统代理，失败不直连。" : settings.mode === "system" ? "忽略应用层代理，按系统路由发包，适用于 VPN / TUN。" : "优先按系统代理规则访问，未匹配时跟随系统路由。"}
            测当前出口使用 Cloudflare，分流规则可能让不同网站使用不同出口。</span>
          </div>}
          {!collapsed && (!native ? (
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
  );
}
