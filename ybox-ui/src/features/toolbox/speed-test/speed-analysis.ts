import type { LatencyResult, SpeedTestNode, TransferResult } from "./speed-test-api";

export const routes: Record<SpeedTestNode,string> = {
  domestic:"默认线路", overseas:"Cloudflare", auto:"国内自动优选", beijing:"北京 · 清华大学",
  nanjing:"南京 · 南京大学", wuhan:"武汉 · 华中科技大学", shenzhen:"深圳 · 南方科技大学", custom:"自定义服务器",
};

export function routeTitle(node:SpeedTestNode) {
  if (node === "overseas" || node === "custom") return "延迟、下载和上传 · " + routes[node];
  return "延迟和下载 · " + (node === "domestic" ? "腾讯云镜像" : routes[node]) + " / 上传 · LibreSpeed 洛杉矶";
}

export type Round = LatencyResult & { download:TransferResult; upload:TransferResult; downloadPeak?:number; uploadPeak?:number };
export function median(values:number[]) {
  const sorted = [...values].sort((a,b) => a-b);
  return (sorted[Math.floor((sorted.length-1)/2)] + sorted[Math.floor(sorted.length/2)])/2;
}

export function summarizeRounds(rounds:Round[]):Round {
  if (rounds.length === 1) return rounds[0];
  const transfer = (key:"download"|"upload") => {
    const ranked = rounds.map(r => r[key]).sort((a,b) => a.mbps-b.mbps);
    const loaded = ranked.flatMap(r => r.loaded ? [r.loaded] : []);
    return { ...ranked[1], loaded: loaded.length >= 2 ? {
      latencyMs:median(loaded.map(l=>l.latencyMs)),
      jitterMs:median(loaded.map(l=>l.jitterMs)), samples:loaded.reduce((n,l)=>n+l.samples,0),
    } : null };
  };
  const p95 = rounds.flatMap(r=>r.p95Ms == null ? [] : [r.p95Ms]);
  return {
    path:rounds.at(-1)?.path, exit:rounds.at(-1)?.exit,
    latencyMs:median(rounds.map(r=>r.latencyMs)), jitterMs:median(rounds.map(r=>r.jitterMs)),
    p95Ms:p95.length ? median(p95) : undefined, samples:median(rounds.map(r=>r.samples)),
    download:transfer("download"), upload:transfer("upload"),
  };
}

export function congestion(idle:number,download?:number,upload?:number) {
  if (download == null || upload == null) return "负载样本不足，建议使用标准模式重测";
  const extra = Math.max(download,upload)-idle;
  if (extra >= 100) return "严重拥塞 · 建议开启路由器智能队列管理或限制并发上传";
  if (extra >= 40) return "明显排队 · 建议暂停后台传输后复测";
  if (extra >= 15) return "轻微排队 · 实时通话可能受影响";
  return "未见明显排队";
}

export function downloadLimit(node:SpeedTestNode,lite:boolean,streams?:number) {
  return lite ? 4 : (streams === 2 || (node === "overseas" && !streams)) ? 40 : 64;
}
