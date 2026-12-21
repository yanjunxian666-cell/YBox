import { Activity, ClipboardList, Copy, Download, Play, Search, Send, Square, Trash2, X } from "lucide-react";
import { useMemo, useRef, useState, type ChangeEvent } from "react";
import { toast } from "sonner";
import { cn, downloadFile } from "@/lib/utils";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { EmptyPanel, HeadersTable, MethodLabel, PanelTabs, ResponsePanel } from "@/features/testing/request/RequestEditor";
import { maskBody, maskHeaders, maskUrl } from "./capture-mask";
import { curlFromRequest, methods, type Header, type HttpMethod, type HttpRequest, type HttpResponse } from "@/features/testing/request/http-client";
import { harJson, parseHar } from "./har";

export interface CaptureEntry {
  id: string;
  at: Date;
  request: HttpRequest;
  bodyOmitted?: boolean;
  outcome: { response?: HttpResponse; error?: string };
}

function contentKind(headers: Header[]): string | undefined {
  const mime = headers.find(({ name }) => name.toLowerCase() === "content-type")?.value.split(";", 1)[0].trim().toLowerCase();
  if (!mime) return undefined;
  if (mime.endsWith("/json") || mime.endsWith("+json")) return "json";
  if (mime.endsWith("/xml") || mime.endsWith("+xml")) return "xml";
  if (mime === "text/html") return "html";
  if (mime.endsWith("/javascript") || mime.endsWith("/ecmascript")) return "js";
  if (mime.startsWith("text/") || mime === "application/x-www-form-urlencoded") return "text";
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("audio/") || mime.startsWith("video/")) return "media";
  if (["application/octet-stream", "application/pdf", "application/zip", "application/gzip", "application/wasm"].includes(mime)) return "binary";
  return undefined;
}

function hasBinaryContent(headers: Header[]): boolean {
  return ["binary", "image", "media"].includes(contentKind(headers) ?? "");
}

export function createCaptureEntry(request: HttpRequest, outcome: CaptureEntry["outcome"], at = new Date()): CaptureEntry {
  const url = maskUrl(request.url);
  const response = outcome.response;
  const bodyOmitted = request.body_base64 !== undefined || (request.body !== undefined && hasBinaryContent(request.headers));
  const requestContentType = request.headers.find(({ name }) => name.toLowerCase() === "content-type")?.value;
  const responseContentType = response?.headers.find(({ name }) => name.toLowerCase() === "content-type")?.value;
  return {
    id: crypto.randomUUID(),
    at,
    request: {
      method: request.method,
      url,
      timeout_ms: request.timeout_ms,
      headers: maskHeaders(request.headers, url),
      body: bodyOmitted ? undefined : maskBody(request.body, requestContentType),
    },
    bodyOmitted,
    outcome: response ? {
      response: {
        ...response,
        headers: maskHeaders(response.headers, url),
        body: hasBinaryContent(response.headers) ? "" : maskBody(response.body, responseContentType) ?? "",
      },
    } : { error: outcome.error?.replaceAll(request.url, url) },
  };
}

const detailTabs = [{ id: "request", label: "请求" }, { id: "response", label: "响应" }] as const;
const contentFilters = [
  { id: "json", label: "JSON" },
  { id: "xml", label: "XML" },
  { id: "text", label: "文本" },
  { id: "html", label: "HTML" },
  { id: "js", label: "JS" },
  { id: "image", label: "图片" },
  { id: "media", label: "媒体" },
  { id: "binary", label: "二进制" },
] as const;
const statusFilters = ["1xx", "2xx", "3xx", "4xx", "5xx"] as const;
const filterGroups = [
  [{ id: "all", label: "All" }],
  [{ id: "http:", label: "HTTP" }, { id: "https:", label: "HTTPS" }],
  contentFilters,
  statusFilters.map((status) => ({ id: status, label: status })),
] as const;

function matchesFilter(filter: string, entry: CaptureEntry): boolean {
  if (filter === "all") return true;
  if (filter === "http:" || filter === "https:") return entry.request.url.startsWith(filter);
  const response = entry.outcome.response;
  if (!response) return false;
  if (/^[1-5]xx$/.test(filter)) return `${Math.floor(response.status / 100)}xx` === filter;
  return contentKind(response.headers) === filter;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

function searchableText(entry: CaptureEntry): string {
  const response = entry.outcome.response;
  return [
    entry.request.method,
    entry.request.url,
    hostOf(entry.request.url),
    response ? String(response.status) : "失败",
    ...entry.request.headers.map(({ name, value }) => `${name}: ${value}`),
    entry.request.body ?? "",
    ...(response?.headers ?? []).map(({ name, value }) => `${name}: ${value}`),
    response?.body ?? "",
    entry.outcome.error ?? "",
  ].join("\n").toLowerCase();
}

export function CaptureWorkspace({ active, onToggle, entries, onClear, onReplay, onImport }: {
  active: boolean;
  onToggle: () => void;
  entries: readonly CaptureEntry[];
  onClear: () => void;
  onReplay?: (entry: CaptureEntry) => void;
  onImport?: (entries: CaptureEntry[]) => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [methodFilter, setMethodFilter] = useState<"all" | HttpMethod>("all");
  const [selection, setSelection] = useState<string>();
  const fileInput = useRef<HTMLInputElement>(null);
  const search = query.trim().toLowerCase();
  const haystacks = useMemo(() => new Map(entries.map((entry) => [entry.id, searchableText(entry)])), [entries]);
  const visible = entries.filter((entry) =>
    matchesFilter(filter, entry) &&
    (methodFilter === "all" || entry.request.method === methodFilter) &&
    (!search || (haystacks.get(entry.id) ?? "").includes(search)),
  );
  const selected = visible.find(({ id }) => id === selection);
  const exportCaptures = () => {
    const data = entries.map((entry) => ({
      id: entry.id,
      at: entry.at.toISOString(),
      request: entry.request,
      bodyOmitted: entry.bodyOmitted,
      response: entry.outcome.response,
      error: entry.outcome.error,
    }));
    downloadFile(`ybox-capture-${Date.now()}.json`, JSON.stringify(data, null, 2), "application/json");
  };
  const exportHar = () => {
    downloadFile(`ybox-capture-${Date.now()}.har`, harJson(entries), "application/json");
  };
  const importHar = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !onImport) return;
    try {
      if (file.size > 5_000_000) throw new Error("HAR 文件不能超过 5 MB。");
      const parsed = parseHar(await file.text());
      onImport(parsed.entries);
      toast.success(`已导入 ${parsed.entries.length} 条抓包记录${parsed.skipped ? `，跳过 ${parsed.skipped} 条无效记录` : ""}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col px-3 pt-2.5 pb-3" aria-label="应用内抓包调试">
      <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-2 rounded-lg border border-border px-3 py-1.5">
        <p className="flex flex-1 items-center gap-2 text-xs font-medium" role="status">
          <span className={cn("size-2 rounded-full", active ? "bg-success" : "bg-muted-foreground/45")} />
          {active ? "正在记录" : "未开启"}
          <span className="font-normal text-muted-foreground">· YBox HTTP 请求</span>
        </p>
        <Button size="sm" variant={active ? "secondary" : "default"} onClick={onToggle}>
          {active ? <Square className="size-3.5" /> : <Play className="size-3.5" />}
          {active ? "停止记录" : "开始记录"}
        </Button>
        <input ref={fileInput} type="file" accept="application/json,.har,.json" className="hidden" aria-hidden="true" onChange={(event) => void importHar(event)} />
        <Button variant="ghost" size="sm" disabled={!onImport} onClick={() => fileInput.current?.click()} title="导入 HAR 文件到抓包列表">
          <Download className="size-3.5 rotate-180" />导入 HAR
        </Button>
        <Button variant="ghost" size="sm" disabled={entries.length === 0} onClick={exportCaptures} title="导出抓包记录 JSON">
          <Download className="size-3.5" />导出 JSON
        </Button>
        <Button variant="ghost" size="sm" disabled={entries.length === 0} onClick={exportHar} title="导出标准 HAR 1.2 文件">
          <Download className="size-3.5" />导出 HAR
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="清空请求记录" title="清空请求记录" disabled={entries.length === 0} onClick={() => { setSelection(undefined); onClear(); }}>
          <Trash2 className="size-3.5" />
        </Button>
      </div>

      <div className="mt-4 flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border px-1.5 pb-1.5">
        <h2 className="whitespace-nowrap px-1 text-xs font-semibold">请求数 ({visible.length}{visible.length !== entries.length ? ` / ${entries.length}` : ""})</h2>
        <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2">
          <select
            aria-label="按方法筛选"
            value={methodFilter}
            onChange={(event) => setMethodFilter(event.target.value as "all" | HttpMethod)}
            className="h-7 rounded-lg border border-border bg-panel px-2 text-xs"
          >
            <option value="all">全部方法</option>
            {methods.map((method) => <option key={method} value={method}>{method}</option>)}
          </select>
          <div className="relative w-full max-w-[420px] flex-1 basis-44">
            <Search className="pointer-events-none absolute top-2 left-2.5 size-3.5 text-muted-foreground" />
            <Input type="search" aria-label="搜索请求" placeholder="搜索 URL、主机、状态码、内容…" className="h-7 pl-8" value={query} onChange={(event) => setQuery(event.target.value)} />
          </div>
        </div>
      </div>

      <div aria-label="请求筛选" className="flex min-h-9 shrink-0 items-center gap-1 overflow-x-auto px-1.5 text-xs whitespace-nowrap">
        {filterGroups.map((group, index) => (
          <div key={group[0].id} className={cn("flex items-center gap-0.5", index > 0 && "border-l border-border pl-1")}>
            {group.map(({ id, label }) => (
              <button key={id} type="button" aria-pressed={filter === id} className={cn("min-h-6 rounded px-2 hover:bg-muted", filter === id ? "bg-muted font-semibold text-foreground" : "text-muted-foreground")} onClick={() => setFilter(id)}>
                {label}
              </button>
            ))}
          </div>
        ))}
      </div>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto border-y border-border">
        <table className="w-full min-w-[30rem] table-fixed text-left text-xs" aria-label="HTTP 请求记录">
          <thead className="sticky top-0 border-b border-border bg-panel-subtle text-muted-foreground">
            <tr>
              <th scope="col" className="w-20 px-3 py-3 font-medium">时间</th>
              <th scope="col" className="w-[4.5rem] px-2 py-3 font-medium">方法</th>
              <th scope="col" className="px-2 py-3 font-medium">URL</th>
              <th scope="col" className="w-[5.5rem] px-2 py-3 font-medium">状态码</th>
              <th scope="col" className="w-36 px-2 py-3 font-medium">主机</th>
              <th scope="col" className="w-[5.5rem] px-2 py-3 font-medium">耗时</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((entry) => {
              const response = entry.outcome.response;
              const url = new URL(entry.request.url);
              return (
                <tr key={entry.id} className={cn("cursor-pointer border-b border-border hover:bg-muted/60", selected?.id === entry.id && "bg-muted")} onClick={() => setSelection(entry.id)}>
                  <td className="truncate px-3 py-2 font-mono text-muted-foreground" title={entry.at.toLocaleString("zh-CN")}>{entry.at.toLocaleTimeString("zh-CN", { hour12: false })}</td>
                  <td className="px-2 py-2"><MethodLabel method={entry.request.method} /></td>
                  <td className="min-w-0 px-2 py-2">
                    <button type="button" className="block w-full min-w-0 truncate text-left font-mono" title={entry.request.url} aria-current={selected?.id === entry.id ? "true" : undefined} onClick={(event) => { event.stopPropagation(); setSelection(entry.id); }}>
                      {entry.request.url}
                    </button>
                  </td>
                  <td className={cn("px-2 py-2 tabular-nums", !response || response.status >= 400 ? "text-danger" : response.status < 300 && "text-success")}>{response?.status ?? "失败"}</td>
                  <td className="truncate px-2 py-2 text-muted-foreground" title={url.host}>{url.host}</td>
                  <td className="px-2 py-2 tabular-nums text-muted-foreground">{response ? `${response.duration_ms} ms` : "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {visible.length === 0 && (
          <div className="flex min-h-32 grow flex-col items-center justify-center gap-3 px-3 py-8 text-center">
            <ClipboardList className="size-12 stroke-[1.2] text-muted-foreground/60" aria-hidden="true" />
            <p className="text-sm font-semibold">{entries.length > 0 ? "没有符合条件的请求" : active ? "等待 YBox 发出请求" : "点击「开始记录」开始抓包"}</p>
            {entries.length === 0 && active && <p className="text-xs text-muted-foreground">打开「API 请求」并发送请求。</p>}
          </div>
        )}
      </div>
      {selected && <CaptureDetails key={selected.id} capture={selected} onReplay={onReplay} onClose={() => setSelection(undefined)} />}
    </section>
  );
}

function CaptureDetails({ capture, onReplay, onClose }: { capture: CaptureEntry; onReplay?: (entry: CaptureEntry) => void; onClose: () => void }) {
  const [tab, setTab] = useState<(typeof detailTabs)[number]["id"]>("response");
  const response = capture.outcome.response;
  const copyCurl = async () => {
    try {
      if (!navigator.clipboard) throw new Error("当前环境不支持剪贴板。");
      await navigator.clipboard.writeText(curlFromRequest(capture.request));
      toast.success("已复制 cURL");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "无法复制 cURL");
    }
  };
  return (
    <div className="mt-2 grid h-[min(42vh,22rem)] min-h-32 shrink-0 grid-rows-[auto_minmax(0,1fr)] overflow-hidden rounded-lg border border-border">
      <div className="flex items-center gap-1 border-b border-border bg-panel-subtle">
        <Activity className="ml-3 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <PanelTabs tabs={detailTabs} active={tab} onChange={setTab} />
        <div className="ml-auto flex shrink-0 items-center gap-1 pr-2">
          <Button variant="ghost" size="icon-sm" aria-label="复制 cURL" title="复制 cURL" onClick={() => void copyCurl()}><Copy className="size-3.5" /></Button>
          {onReplay && <Button size="sm" variant="secondary" onClick={() => onReplay(capture)}><Send className="size-3.5" />在 API 请求中打开</Button>}
          <Button variant="ghost" size="icon-sm" aria-label="关闭请求详情" title="关闭请求详情" onClick={onClose}><X className="size-3.5" /></Button>
        </div>
      </div>
      {tab === "response" ? (
        response && hasBinaryContent(response.headers) ? (
          <div className="min-h-0 overflow-auto">
            <HeadersTable headers={response.headers} />
            <p className="px-3 py-3 text-xs text-muted-foreground">二进制响应仅保留请求记录和响应头。</p>
          </div>
        ) : <ResponsePanel result={response} error={capture.outcome.error} />
      ) : (
        <div className="min-h-0 overflow-auto">
          <p className="flex items-start gap-2 border-b border-border px-3 py-2.5 text-xs"><MethodLabel method={capture.request.method} /><span className="min-w-0 font-mono break-all">{capture.request.url}</span></p>
          <HeadersTable headers={capture.request.headers} />
          {capture.bodyOmitted ? <EmptyPanel>二进制请求体已省略</EmptyPanel> : capture.request.body && <pre className="border-t border-border p-3 font-mono text-xs break-all whitespace-pre-wrap">{capture.request.body}</pre>}
        </div>
      )}
    </div>
  );
}
