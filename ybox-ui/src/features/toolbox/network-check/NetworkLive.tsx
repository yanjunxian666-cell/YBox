import { useEffect, useRef, useState } from "react";
import { Activity, Route } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { isTauri } from "@/services/tauri";
import { liveApi, type DnsComparison, type EchoReply } from "@/features/toolbox/speed-test/speed-test-api";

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
