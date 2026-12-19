import { useEffect, useRef, useState } from "react";
import { Activity, Network, Route, Wifi } from "lucide-react";
import { Button } from "../ui/Button";
import { Input, Select } from "../ui/Input";
import { isTauri } from "../../services/tauri";
import { liveApi, type Adapter, type AdapterDetails, type DnsComparison, type EchoReply } from "./speed-test-api";

type Binding = { index: number; address: string };
type Reading = { row: Adapter; at: number };
export function throughput(prev: Reading | undefined, next: Reading) {
  if (!prev || prev.row.index !== next.row.index || prev.row.name !== next.row.name) return;
  const dt = next.at - prev.at;
  const rx = next.row.rx - prev.row.rx;
  const tx = next.row.tx - prev.row.tx;
  if (dt <= 0 || dt > 5000 || rx < 0 || tx < 0) return;
  return { rx: rx * 0.008 / dt, tx: tx * 0.008 / dt };
}

function Spark({ values, label, color, maxValue }: { maxValue?:number; values: (number | null)[]; label: string; color: string }) {
  const max = maxValue ?? Math.max(0.01, ...values.map(v => v ?? 0));
  const x = (i: number) => 298 - (values.length - i - 1) * 296 / 59;
  const y = (v: number) => 39 - v / max * 35;
  const path = values.map((v, i) => v == null ? "" : (values[i - 1] == null ? "M" : "L") + x(i) + " " + y(v)).join(" ");
  return <svg role="img" aria-label={label} viewBox="0 0 300 44" preserveAspectRatio="none" className="mt-1 h-11 w-full">
    <path d="M0 40H300 M0 21H300" stroke="var(--border)" strokeDasharray="3 3" />
    <path d={path} stroke={color} strokeWidth={1.6} fill="none" vectorEffect="non-scaling-stroke" />
    {values.map((v, i) => v == null
      ? <path key={i} d={"M" + x(i) + " 34v7"} stroke="var(--danger)" strokeWidth={2} />
      : (values[i+1] == null && <circle key={i} cx={x(i)} cy={y(v)} r={2} fill={color} />))}
  </svg>;
}

export function wifiBand(mhz?: number | null) {
  if (!mhz) return "频段未知";
  if (mhz >= 2400 && mhz < 2500) return "2.4 GHz";
  if (mhz >= 4900 && mhz < 5925) return "5 GHz";
  if (mhz >= 5925 && mhz <= 7125) return "6 GHz";
  return mhz + " MHz";
}

function InterfaceDetails({ index }: { index:number }) {
  const [info,setInfo] = useState<AdapterDetails>();
  const [pending,setPending] = useState(false);
  const [error,setError] = useState("");
  async function read() {
    setPending(true);
    setError("");
    setInfo(undefined);
    try { setInfo(await liveApi.details(index)); }
    catch (e) { setError(String(e)); }
    finally { setPending(false); }
  }
  return <div className="mt-2 flex flex-wrap items-center gap-2 break-all text-[11px]">
    <Button size="sm" variant="ghost" disabled={pending} onClick={() => void read()}>{pending ? "查询网关中…" : info ? "刷新网关与 DNS" : "检测网关、DNS 与代理"}</Button>
    {error && <span className="text-danger">{error}</span>}
    {info && <>
      <span>网关 {info.gateway ?? "未配置"} {info.gateway && (info.gatewayMs == null ? "未回应 ICMP" : info.gatewayMs.toFixed(1)+" ms · "+info.replies+"/3")}</span>
      <span>DNS {info.dns.join("、") || "未配置"}</span>
      <span>系统代理 {info.proxy ? "开启" : "关闭"} · PAC {info.pac ? "已设置" : "未设置"} · 环境代理 {info.envProxy ? "已设置" : "未设置"}</span>
    </>}
  </div>;
}

export function AdapterPanel({ binding, onSelect, locked }: {
  binding?: Binding; onSelect: (binding?: Binding) => void; locked: boolean;
}) {
  const [rows, setRows] = useState<Adapter[]>([]);
  const [rates, setRates] = useState<{ rx: number; tx: number }[]>([]);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!isTauri()) return;
    let closed = false;
    let timer: number | undefined;
    let prev: Reading | undefined;
    setRates([]);
    async function poll() {
      try {
        const list = await liveApi.adapters();
        if (closed) return;
        setRows(list);
        setReady(true);
        setError("");
        const row = binding ? list.find(r => r.index === binding.index && r.addresses.includes(binding.address))
          : list.find(r => r.preferred);
        const next = row ? { row, at: performance.now() } : undefined;
        const rate = next && throughput(prev, next);
        setRates(old => rate ? [...old.slice(-59), rate] : []);
        prev = next;
      } catch (e) {
        if (closed) return;
        prev = undefined;
        setError(String(e));
        setRows([]);
        setRates([]);
      }
      if (!closed) timer = window.setTimeout(poll, 1000);
    }
    void poll();
    return () => { closed = true; window.clearTimeout(timer); };
  }, [binding]);
  const selected = binding ? rows.find(r => r.index === binding.index && r.addresses.includes(binding.address))
    : rows.find(r => r.preferred);
  const wifi = selected?.wifi;
  const value = binding ? binding.index + "/" + binding.address : "";
  return <section id="network-adapter" aria-label="网卡与实时流量" className="rounded-2xl border border-border bg-panel p-4">
    <div className="flex flex-wrap items-center gap-2">
      <h2 className="mr-auto flex items-center gap-2 text-[13px] font-semibold"><Network size={15} />网卡与实时流量</h2>
      <Select aria-label="测速网卡" className="h-8 w-full max-w-full text-xs @min-[600px]:w-72" disabled={locked || !isTauri()}
        value={value} onChange={e => {
          const [index, address] = e.target.value.split("/");
          onSelect(address ? { index: Number(index), address } : undefined);
        }}>
        <option value="">自动 · 系统路由</option>
        {binding && !selected && <option value={value}>所选地址已断开</option>}
        {rows.flatMap(r => r.addresses.map(address => <option key={r.index + "/" + address} value={r.index + "/" + address}>{r.name} · {address}</option>))}
      </Select>
    </div>
    <div className="mt-3 grid gap-3 text-xs @min-[660px]:grid-cols-[1.2fr_1fr_1fr]">
      <div className="min-w-0 space-y-1.5 self-center break-all text-muted-foreground">
        {selected ? <>
          <p className="font-medium text-foreground">{selected.name} · {selected.kind}</p>
          <p>链路 ↓ {selected.linkMbps ?? "—"} / ↑ {selected.transmitMbps ?? "—"} Mbps</p>
          {wifi && <p>{wifi.protocol} · {wifiBand(wifi.mhz)}</p>}
          {wifi ? <p><Wifi size={13} className="mr-1 inline" />{wifi.ssid || "隐藏网络"} · 信号 {wifi.signal}%{wifi.channel ? " · 信道 " + wifi.channel : ""}</p>
            : selected.kind === "Wi-Fi" && <p>Wi-Fi 详情不可用，请检查 Windows 位置权限。</p>}
        </> : <p>{error || (!isTauri() ? "请在桌面端查看" : !ready ? "正在读取网卡…" : binding ? "网卡已断开，请重新选择" : "未找到默认 IPv4 接口，请手动选择")}</p>}
      </div>
      <div className="col-span-1 grid grid-cols-2 gap-2 @min-[660px]:col-span-2">
        {(["rx","tx"] as const).map(k => {
          const label = k === "rx" ? "接收" : "发送";
          return <div key={k} className="min-w-0 rounded-xl bg-panel-subtle px-3 py-2 tabular-nums">
            <span className="text-muted-foreground">{label} </span><strong>{rates.at(-1)?.[k].toFixed(2) ?? "—"}</strong> Mbps
            <Spark label={label + "流量曲线"} values={rates.map(r => r[k])} color={k === "rx" ? "#10b7cf" : "#8973e8"} />
          </div>;
        })}
      </div>
    </div>
    {selected && <InterfaceDetails key={selected.index} index={selected.index} />}
    {rows.length > 0 && <p className="mt-1 break-all text-[11px] text-muted-foreground">活动虚拟或软件接口 · {rows.filter(r => r.software).map(r => r.name).join("、") || "未检测到"}</p>}
    <p className="mt-2 text-[11px] text-muted-foreground">显示网卡全部应用近 60 次流量采样。自动模式参考默认 IPv4 路由，手动选择仅绑定网页测速的源地址。</p>
  </section>;
}

export function quality(rows: EchoReply[]) {
  const valid = rows.flatMap(r => r.status === "Success" && r.ms != null ? [r.ms] : []);
  const sorted = [...valid].sort((a,b) => a-b);
  const avg = valid.length ? valid.reduce((sum,n) => sum+n,0) / valid.length : null;
  const loss = rows.length ? (1 - valid.length / rows.length) * 100 : null;
  const p95 = sorted[Math.ceil(sorted.length * .95) - 1] ?? null;
  const jitter = valid.length > 1 ? valid.slice(1).reduce((sum,n,i) => sum+Math.abs(n-valid[i]),0)/(valid.length-1) : null;
  const advice = rows.length < 5 ? "至少 5 次采样后分析质量" : !valid.length ? "没有 ICMP 回应，目标可能限制 Ping，请结合 TCP 检测判断"
    : (loss ?? 0) >= 2 ? "存在丢包，建议对比网关和公网目标" : (jitter ?? 0) > 30 ? "延迟波动较大，建议检查无线信号及后台传输"
    : p95 > 150 ? "高延迟，建议对比距离更近的节点" : "当前目标响应较稳定";
  return { avg, loss, p95, jitter, advice };
}

export function grade(rows:EchoReply[]) {
  if (rows.length < 5) return "采样中";
  const {loss,p95,jitter} = quality(rows);
  if (p95 == null || loss == null) return "无法评级";
  if (loss >= 5 || p95 >= 300 || (jitter ?? 0) >= 60) return "D · 较差";
  if (loss >= 2 || p95 >= 150 || (jitter ?? 0) >= 30) return "C · 波动";
  if (loss > 0 || p95 >= 80 || (jitter ?? 0) >= 15) return "B · 良好";
  return "A · 优秀";
}

function DnsCompare({host}:{host:string}) {
  const [results,setResults] = useState<DnsComparison[]>([]);
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  async function compare() {
    setBusy(true);
    setError("");
    setResults([]);
    try {setResults(await liveApi.compare(host));}
    catch (e) {setError(String(e));}
    finally {setBusy(false);}
  }
  const distinct = new Set(results.filter(r=>r.addresses.length).map(r=>r.addresses.join(",")));
  return <div className="space-y-2 border-t border-border pt-2">
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" variant="ghost" disabled={busy || !host || !isTauri()} onClick={() => void compare()}>{busy ? "查询中…" : "多 DNS 对比"}</Button>
      <span className="text-[11px] text-muted-foreground">将上方域名发送到阿里、腾讯、Cloudflare 和 Google 公共 DNS 查询 A / AAAA，避免填写内部域名。</span>
    </div>
    {error && <p className="text-danger">{error}</p>}
    {results.map(r => <div key={r.server} className="grid gap-1 rounded-lg bg-panel-subtle p-2 tabular-nums @min-[540px]:grid-cols-[6rem_6rem_1fr]">
      <strong>{r.server}</strong><span>{r.ms.toFixed(1)} ms</span>
      <span className="break-all">{r.addresses.join("、") || "无地址记录"} {r.errors.join(" · ")}</span>
    </div>)}
    {distinct.size > 1 && <p>解析地址存在差异，可能来自 CDN 调度或缓存更新时间不同。</p>}
  </div>;
}

export function DiagnosticsPanel() {
  const [host, setHost] = useState("example.com");
  const [target, setTarget] = useState("");
  const [rows, setRows] = useState<EchoReply[]>([]);
  const [trace, setTrace] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const cancelling = useRef<string | null>(null);
  const active = useRef<string | null>(null);
  useEffect(() => () => {
    const id = active.current;
    active.current = null;
    if (id) void liveApi.stop(id).catch(() => undefined);
  }, []);
  async function begin(route: boolean) {
    if (active.current || !host.trim()) return;
    cancelling.current = null;
    const id = crypto.randomUUID();
    active.current = id;
    setBusy(true);
    setTarget(host.trim());
    setRows([]);
    setTrace(route);
    setMessage("");
    try {
      await liveApi.run(host.trim(), route, id, reply => {
        if (active.current === id) setRows(old => [...old.slice(-119), reply]);
      });
      if (active.current === id) setMessage(cancelling.current === id ? "已停止检测" : "追踪结束");
    } catch (e) {
      if (active.current === id) setMessage(cancelling.current === id ? "已停止检测" : String(e));
    } finally {
      if (active.current === id) { active.current = null; setBusy(false); }
    }
  }
  async function stop() {
    const id = active.current;
    if (!id) return;
    try {
      cancelling.current = id;
      await liveApi.stop(id);
      if (active.current === id) setMessage("正在停止检测…");
    } catch (e) { cancelling.current = null; setMessage("未能停止检测，请重试。" + String(e)); }
  }
  const stats = quality(rows);
  const last = rows.at(-1);
  return <section id="network-quality" aria-label="网络质量" className="space-y-3 rounded-2xl border border-border bg-panel p-4 text-xs">
    <div className="flex flex-wrap items-center gap-2">
      <h2 className="mr-auto flex items-center gap-2 text-[13px] font-semibold"><Activity size={15} />网络质量</h2>
      <Input aria-label="质量检测目标" disabled={busy} value={host} className="h-8 w-48 max-w-full" placeholder="域名或 IP" onChange={e => setHost(e.target.value)} />
      {busy ? <Button size="sm" onClick={() => void stop()}>停止{trace ? "追踪" : " Ping"}</Button> : <>
        <Button size="sm" disabled={!host.trim() || !isTauri()} onClick={() => void begin(false)}>持续 Ping</Button>
        <Button size="sm" variant="ghost" disabled={!host.trim() || !isTauri()} onClick={() => void begin(true)}><Route size={14} />路由追踪</Button>
      </>}
    </div>
    <p className="break-all text-[11px] text-muted-foreground">ICMP · 系统路由 · 每秒约 1 次或最多追踪 30 跳。{target && " " + target + " · "}{busy && (trace ? "追踪中" : "采样中")} {message}</p>
    {last && (trace ? <>
      <div className="max-h-56 overflow-auto rounded-xl border border-border">
        <table className="w-full text-left tabular-nums"><thead className="sticky top-0 bg-panel-subtle"><tr>{["跳数","地址","耗时","状态"].map(t => <th className="p-2" key={t}>{t}</th>)}</tr></thead>
          <tbody>{rows.map(r => <tr key={r.seq} className="border-t border-border">
            <td className="p-2">{r.seq}</td><td className="break-all p-2">{r.address ?? "*"}</td><td className="p-2">{r.ms == null ? "—" : r.ms + " ms"}</td>
            <td className="p-2">{r.status === "Success" ? "到达目标" : r.status === "TtlExpired" ? "中间节点" : r.status === "TimedOut" ? "超时" : r.status}</td>
          </tr>)}</tbody>
        </table>
      </div>
      <p className="text-muted-foreground">{last.seq === 30 && last.status !== "Success" && "达到跳数上限，未确认到达。"}中间节点可能不响应 ICMP，单跳超时不能判定链路中断。</p>
    </> : <>
      <div className="grid grid-cols-2 gap-2 @min-[600px]:grid-cols-5">
        {([["最新",last.status === "Success" ? last.ms : null],["平均",stats.avg],["P95",stats.p95],["抖动",stats.jitter],["丢包",stats.loss]] as const).map(([name,v]) =>
          <div className="rounded-lg bg-panel-subtle p-2 tabular-nums" key={name}>{name} <strong>{v == null ? "—" : v.toFixed(1) + (name === "丢包" ? "%" : " ms")}</strong></div>)}
      </div>
      <p><b>{grade(rows)}</b> · 近 60 次响应延迟和滚动丢包率</p>
      <Spark label="持续 Ping 延迟曲线" color="#10b7cf" values={rows.slice(-60).map(r => r.status === "Success" ? r.ms : null)} />
      <Spark label="持续 Ping 丢包率曲线" color="#e67848" maxValue={100} values={rows.map((_,i)=>quality(rows.slice(Math.max(i-9,0),i+1)).loss).slice(-60)} />
      <p className="text-[11px] text-muted-foreground">蓝色为延迟，橙色为最近 10 次请求的丢包率（0–100%）。</p>
      <p className="break-all text-muted-foreground">累计 {last.seq} 次 · 最近 {rows.length} 次统计 · {last.status === "Success" ? last.address : last.status} · {stats.advice}</p>
    </>)}
    <DnsCompare key={host} host={host.trim()} />
  </section>;
}
