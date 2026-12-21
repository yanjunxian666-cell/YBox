import { Input, Select } from "@/components/ui/Input";
import { congestion, downloadLimit, routes } from "./speed-analysis";
import type { SpeedTestNode } from "./speed-test-api";
import type { useSpeedTest } from "./useSpeedTest";

type Test = ReturnType<typeof useSpeedTest>;
export function SpeedOptionsPanel({ test }: { test: Test }) {
  const { node, selectNode, lite, settings, configure, contract, setContract, round, rounds, resolved, running, stopping } = test;
  const count = settings.triple ? 3 : 1;
  const budget = (downloadLimit(node, lite, settings.streams) + (lite ? 0.5 : 16)) * count;
  return <div className="space-y-2 rounded-xl border border-border bg-panel p-3 text-xs">
    <fieldset disabled={running || stopping} className="grid grid-cols-2 gap-2 @min-[720px]:grid-cols-4">
      <label>测速节点
        <Select className="mt-1 w-full" value={node} onChange={e => selectNode(e.target.value as SpeedTestNode)}>
          {Object.entries(routes).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
        </Select>
      </label>
      <label>测速协议
        <Select className="mt-1 w-full" value={settings.family} onChange={e => configure({family:e.target.value})}>
          <option value="auto">自动</option><option value="v4">仅 IPv4</option><option value="v6">仅 IPv6</option>
        </Select>
      </label>
      <label>并发连接
        <Select className="mt-1 w-full" value={settings.streams} onChange={e => configure({streams:Number(e.target.value)})}>
          <option value={0}>自动调节</option><option value={2}>2 路并发</option><option value={4}>4 路并发</option>
        </Select>
      </label>
      <label>测速次数
        <Select className="mt-1 w-full" value={count} onChange={e => configure({triple:e.target.value === "3"})}>
          <option value={1}>单次</option><option value={3}>连续三次 · 取中位数</option>
        </Select>
      </label>
      {node === "custom" && <div className="col-span-full grid gap-2">
        <p className="text-muted-foreground">使用受信任的公网 HTTPS 接口。延迟 GET 返回小文件，下载 GET 支持 Range，上传 POST 接收固定测试数据并返回空响应或小型回执。地址仅在当前页面使用。</p>
        {["延迟地址","下载地址","上传地址"].map((label,i) => <Input key={label} aria-label={label} placeholder={label+" · https://"} value={settings.custom[i]} onChange={e => {
          const custom = [...settings.custom] as typeof settings.custom;
          custom[i] = e.target.value.trim();
          configure({ custom });
        }} />)}
      </div>}
    </fieldset>
    <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
      <span className="mr-auto">预计传输上限 <b className="text-foreground">{budget} MiB</b> · 含预热，不含延迟探测和协议开销</span>
      {(["down","up"] as const).map(k => <label key={k} className="flex items-center gap-1">签约{k === "down" ? "下行" : "上行"}
        <Input className="h-7 w-20" type="number" min="0" placeholder="Mbps" value={contract[k]} onChange={e => setContract({...contract,[k]:e.target.value})} />
      </label>)}
    </div>
    {node === "auto" && <p className="text-muted-foreground">{resolved ? "已选择 " + routes[resolved] : "从可分段下载的国内节点中选择三次 HTTP 响应中位数最低的一条。"}</p>}
    {settings.triple && <div className="flex flex-wrap gap-3 text-[11px] tabular-nums">
      <strong>{running ? "第 " + round + " / 3 轮" : rounds.length === 3 ? "各指标取中位数 · 曲线为第三轮" : "同节点连续测量"}</strong>
      {rounds.map((r,i) => <span key={i}>第 {i+1} 轮 ↓ {r.download.mbps} / ↑ {r.upload.mbps} Mbps · {r.latencyMs} ms</span>)}
    </div>}
  </div>;
}

export function SpeedAnalysis({test}:{test:Test}) {
  const { metrics, contract, rounds } = test;
  if (!metrics.download || !metrics.upload || metrics.latencyMs == null) return null;
  const idle = metrics.latencyMs;
  const loaded = [metrics.download.loaded?.latencyMs, metrics.upload.loaded?.latencyMs];
  return <section aria-label="负载延迟分析" className="space-y-2 rounded-xl border border-border bg-panel p-3 text-xs tabular-nums">
    <div className="flex flex-wrap gap-2">
      <strong>Bufferbloat</strong>
      <span>{congestion(idle,loaded[0],loaded[1])}</span>
    </div>
    <p className="text-muted-foreground">空闲 HTTP {idle.toFixed(2)} ms · 以同一延迟节点对比上下行负载，至少 3 个有效样本。未跑满带宽时仅供参考。</p>
    <div className="grid gap-2 @min-[520px]:grid-cols-2">
      {([metrics.download,metrics.upload]).map((result,i) => {
        const value = loaded[i];
        const signed = Number(i ? contract.up : contract.down);
        const rates = rounds.map(r => (i ? r.upload : r.download).mbps);
        const spread = Math.max(...rates) - Math.min(...rates);
        return <div key={i} className="space-y-1 rounded-lg bg-panel-subtle p-2.5">
          <p>{i ? "上传" : "下载"}负载延迟 <b>{value == null ? "样本不足" : value.toFixed(2)+" ms"}</b>
            {value != null && <span> · {value >= idle ? "+" : ""}{(value-idle).toFixed(2)} ms</span>}</p>
          {signed > 0 && <p>达到签约 {signed} Mbps 的 <b>{(100*result.mbps/signed).toFixed(1)}%</b></p>}
          {rates.length === 3 && <p>三轮极差 {spread.toFixed(2)} Mbps</p>}
        </div>;
      })}
    </div>
  </section>;
}
