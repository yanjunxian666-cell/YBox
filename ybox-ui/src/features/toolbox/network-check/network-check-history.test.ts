import { beforeEach, describe, expect, it } from "vitest";
import type { ProbeEndpoint, TargetProbe } from "@/features/toolbox/speed-test/speed-test-api";
import {
  addCheckHistory,
  buildCurlCommand,
  buildTargetUrl,
  checkHistoryKey,
  checkPortList,
  checkTargetLabel,
  exportFilename,
  isPrivateTarget,
  loadCheckHistory,
  MAX_CHECK_HISTORY,
  probeToMarkdown,
  saveCheckHistory,
  type NetworkCheckHistoryEntry,
} from "./network-check-history";

const ok = (latencyMs: number, status: number | null = null): ProbeEndpoint => ({
  reachable: true,
  latencyMs,
  status,
  message: null,
});

function makeProbe(overrides: Partial<TargetProbe> = {}): TargetProbe {
  return {
    host: "example.com",
    path: "/api?x=1",
    probeIp: "93.184.216.34",
    dns: {
      resolved: true,
      addresses: ["93.184.216.34"],
      latencyMs: 12.5,
      message: null,
      server: "223.5.5.5",
      records: [{ recordType: "A", name: "example.com", value: "93.184.216.34", ttl: 300 }],
      cnameChain: ["edge.example.com"],
      usedTypes: ["A", "CNAME"],
    },
    icmp: {
      available: true,
      sent: 4,
      received: 4,
      packetLossPercent: 0,
      minMs: 12,
      avgMs: 15.2,
      maxMs: 20,
      message: null,
      jitterMs: 1.5,
      targetIp: "93.184.216.34",
    },
    ping: ok(18.5),
    tcp80: ok(18.5),
    tcp443: ok(42.25),
    http: {
      ...ok(55.1, 200),
      finalUrl: "http://example.com:8443/api?x=1",
      redirects: [],
      server: "nginx",
      contentType: "text/html",
      httpVersion: "HTTP/1.1",
      remoteIp: "93.184.216.34",
      title: "Example",
      headers: [{ name: "x-test", value: "1" }],
      timings: { dnsMs: 12.5, tcpMs: 18.5, tlsMs: null, ttfbMs: 40, totalMs: 45 },
      stats: { samples: 3, minMs: 38, avgMs: 40, maxMs: 42, jitterMs: 2 },
      tls: null,
    },
    https: {
      ...ok(66.4, 200),
      finalUrl: "https://example.com:8443/api?x=1",
      redirects: [],
      server: "cloudflare",
      contentType: "text/html",
      httpVersion: "HTTP/2",
      remoteIp: "93.184.216.34",
      title: "Example",
      headers: [],
      timings: { dnsMs: 12.5, tcpMs: 42.25, tlsMs: 31.5, ttfbMs: 60, totalMs: 66 },
      stats: { samples: 3, minMs: 64, avgMs: 66, maxMs: 69, jitterMs: 2.5 },
      tls: {
        subject: "CN=example.com",
        issuer: "CN=Test CA",
        validFrom: "2026-01-01 00:00:00 GMT",
        validTo: "2027-01-01 00:00:00 GMT",
        daysRemaining: 20,
        verifyOk: true,
        message: null,
        protocol: "TLS 1.3",
        cipher: "TLS_AES_256_GCM_SHA384",
        sans: ["example.com", "*.example.com"],
        sanMatch: true,
        chain: [{ subject: "CN=example.com", issuer: "CN=Test CA", validTo: "2027-01-01 00:00:00 GMT" }],
        handshakeMs: 31.5,
      },
    },
    customPort: ok(25.3),
    customPortNumber: 8443,
    customPorts: [{ port: 8443, endpoint: ok(25.3) }],
    dualStack: {
      ipv4: {
        family: "IPv4",
        address: "93.184.216.34",
        tcp443: ok(42.25),
        tcp80: ok(18.5),
        tcpPort: ok(25.3),
        tcpPortNumber: 8443,
        https: ok(66.4, 200),
        http: ok(55.1, 200),
        icmp: null,
      },
      ipv6: null,
    },
    ...overrides,
  };
}

beforeEach(() => {
  localStorage.clear();
});

describe("network-check-history", () => {
  it("保存与读取检测历史并限制最多 20 条", () => {
    let entries: NetworkCheckHistoryEntry[] = [];
    for (let index = 0; index < MAX_CHECK_HISTORY + 3; index += 1) {
      entries = addCheckHistory(entries, {
        id: `id-${index}`,
        at: 1_700_000_000_000 + index,
        probe: makeProbe({ host: `host${index}.example.com` }),
        diagnosis: null,
        comparison: [],
      });
    }
    expect(entries).toHaveLength(MAX_CHECK_HISTORY);
    expect(entries[0].id).toBe(`id-${MAX_CHECK_HISTORY + 2}`);
    saveCheckHistory(entries);
    const loaded = loadCheckHistory();
    expect(loaded).toHaveLength(MAX_CHECK_HISTORY);
    expect(loaded[0].probe.host).toBe(`host${MAX_CHECK_HISTORY + 2}.example.com`);

    localStorage.setItem(checkHistoryKey, JSON.stringify([{ id: "bad" }, null, 1]));
    expect(loadCheckHistory()).toEqual([]);
  });

  it("生成包含端口与路径的导出文件名、目标地址与 cURL 命令", () => {
    const probe = makeProbe();
    expect(checkPortList(probe)).toEqual([8443]);
    expect(checkTargetLabel(probe)).toBe("example.com:8443/api?x=1");
    expect(exportFilename(probe, "json")).toMatch(
      /^ybox-network-check-example\.com-8443-api-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.json$/,
    );
    expect(exportFilename(probe, "md")).toMatch(/\.md$/);
    expect(buildTargetUrl(probe)).toBe("https://example.com:8443/api?x=1");
    expect(buildTargetUrl(makeProbe({ https: { ...makeProbe().https, reachable: false } }))).toBe(
      "http://example.com:8443/api?x=1",
    );

    const curl = buildCurlCommand(probe, {
      method: "HEAD",
      timeoutMs: 5000,
      hostHeader: "example.test",
      sni: "sni.example.com",
    });
    expect(curl).toContain("curl -i -X HEAD --max-time 5");
    expect(curl).toContain('-H "Host: example.test"');
    expect(curl).toContain("--resolve sni.example.com:8443:93.184.216.34");
    expect(curl).toContain("https://sni.example.com:8443/api?x=1");
  });

  it("历史、重定向、文件名和报告移除查询参数与敏感响应头",()=>{
    const probe=makeProbe({path:"/path?token=privatevalue",scheme:"https"});
    probe.http.headers=[{name:"Set-Cookie",value:"privatevalue"},{name:"Content-Type",value:"text/plain"}];
    probe.https.redirects=[{url:"https://a.test/?secret=privatevalue",status:302,location:"/login?key=privatevalue"}];
    const entry={id:"sample",probe,at:1,comparison:[],diagnosis:null,options:{timeoutMs:5000,method:"HEAD",ipFamily:"both",sni:"test.example"} as const};
    saveCheckHistory([entry]);
    expect(localStorage.getItem(checkHistoryKey)).not.toContain("privatevalue");
    expect(probeToMarkdown(entry)).not.toContain("privatevalue");
    expect(exportFilename(probe,"md")).not.toContain("privatevalue");
    const [stored]=loadCheckHistory();
    expect(stored.options).toEqual(entry.options);
    expect(stored.probe.http.headers).toHaveLength(1);
    expect(stored.omittedQuery).toBe(true);
    expect(probe.path).toContain("token=");
  });

  it("识别内网与本机目标", () => {
    for (const host of ["localhost", "192.168.1.10", "10.0.0.1", "172.16.0.1", "127.0.0.1", "::1", "fd00::1", "printer.local", "nas"]) {
      expect(isPrivateTarget(host), host).toBe(true);
    }
    for (const host of ["example.com", "8.8.8.8", "1.1.1.1", "2606:2800:220:1:248:1893:25c8:1946"]) {
      expect(isPrivateTarget(host), host).toBe(false);
    }
  });

  it("生成 Markdown 检测报告", () => {
    const probe = makeProbe();
    const markdown = probeToMarkdown({
      id: "entry",
      at: 1_700_000_000_000,
      probe,
      diagnosis: "HTTPS 证书将在 20 天后过期，建议尽快续期。",
      comparison: ["Ping 18.50 ms → 20.00 ms（+1.50 ms）"],
    });
    expect(markdown).toContain("# YBox 网络检测报告");
    expect(markdown).toContain("example.com:8443/api");
    expect(markdown).not.toContain("?x=1");
    expect(markdown).toContain("## DNS");
    expect(markdown).toContain("| A | example.com | 93.184.216.34 | 300s |");
    expect(markdown).toContain("CNAME 链：edge.example.com");
    expect(markdown).toContain("分阶段耗时：DNS 12.50 ms，TCP 42.25 ms，TLS 31.50 ms");
    expect(markdown).not.toContain("| x-test | 1 |");
    expect(markdown).toContain("协议：TLS 1.3");
    expect(markdown).toContain("加密套件：TLS_AES_256_GCM_SHA384");
    expect(markdown).toContain("SAN：example.com、*.example.com（匹配）");
    expect(markdown).toContain("## 双栈对比");
    expect(markdown).toContain("HTTPS 证书将在 20 天后过期");
  });
});
