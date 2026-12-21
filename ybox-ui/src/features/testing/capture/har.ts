import type { CaptureEntry } from "./CaptureWorkspace";
import { mask, maskBody, maskHeaders, maskUrl } from "./capture-mask";
import { methods, type Header, type HttpMethod, type HttpResponse } from "@/features/testing/request/http-client";

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function headerValue(headers: ReadonlyArray<{ name: string; value: string }>, name: string): string | undefined {
  return headers.find((header) => header.name.toLowerCase() === name)?.value;
}

function parseQuery(url: string): Array<{ name: string; value: string }> {
  try {
    return [...new URL(url).searchParams].map(([name, value]) => ({ name, value }));
  } catch {
    return [];
  }
}

function parseCookies(header: string | undefined): Array<{ name: string; value: string }> {
  if (!header) return [];
  return header.split(";").map((part) => part.trim()).filter(Boolean).flatMap((part) => {
    const index = part.indexOf("=");
    if (index <= 0) return [];
    return [{ name: part.slice(0, index).trim(), value: part.slice(index + 1).trim() }];
  });
}

export function buildHar(entries: readonly CaptureEntry[]) {
  return {
    log: {
      version: "1.2",
      creator: { name: "YBox", version: "0.1.0" },
      entries: entries.map((entry) => {
        const response = entry.outcome.response;
        const requestUrl = maskUrl(entry.request.url);
        const requestHeaders = maskHeaders(entry.request.headers, requestUrl);
        const responseHeaders = maskHeaders(response?.headers ?? [], requestUrl);
        const requestContentType = headerValue(requestHeaders, "content-type") ?? "";
        const responseContentType = headerValue(responseHeaders, "content-type") ?? "";
        const postText = maskBody(entry.request.body, requestContentType);
        const responseText = maskBody(response?.body, responseContentType) ?? "";
        const cookies = parseCookies(headerValue(entry.request.headers, "cookie")).map(({ name }) => ({ name, value: mask }));
        const time = response?.duration_ms ?? 0;
        return {
          startedDateTime: entry.at.toISOString(),
          time,
          request: {
            method: entry.request.method,
            url: requestUrl,
            httpVersion: "HTTP/1.1",
            cookies,
            headers: requestHeaders.map(({ name, value }) => ({ name, value })),
            queryString: parseQuery(requestUrl),
            ...(postText !== undefined
              ? { postData: { mimeType: requestContentType, text: postText } }
              : {}),
            headersSize: -1,
            bodySize: postText !== undefined ? byteLength(postText) : 0,
          },
          response: response ? {
            status: response.status,
            statusText: response.status_text,
            httpVersion: "HTTP/1.1",
            cookies: [],
            headers: responseHeaders.map(({ name, value }) => ({ name, value })),
            content: {
              size: response.bytes_received,
              mimeType: responseContentType,
              text: responseText,
            },
            redirectURL: headerValue(responseHeaders, "location") ?? "",
            headersSize: -1,
            bodySize: response.bytes_received,
            _truncated: response.truncated,
          } : {
            status: 0,
            statusText: "",
            httpVersion: "HTTP/1.1",
            cookies: [],
            headers: [],
            content: { size: 0, mimeType: "" },
            redirectURL: "",
            headersSize: -1,
            bodySize: -1,
            _error: entry.outcome.error ?? "请求失败",
          },
          cache: {},
          timings: { blocked: -1, dns: -1, connect: -1, send: 0, wait: time, receive: 0 },
          _ybox: { id: entry.id, bodyOmitted: entry.bodyOmitted === true },
        };
      }),
    },
  };
}

export function harJson(entries: readonly CaptureEntry[]): string {
  return JSON.stringify(buildHar(entries), null, 2);
}

const harMaxEntries = 100;

function harHeaders(raw: unknown): Header[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const header = item as Record<string, unknown>;
    if (typeof header.name !== "string" || typeof header.value !== "string") return [];
    return [{ name: header.name, value: header.value }];
  });
}

function harPostBody(raw: unknown): string | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const post = raw as { text?: unknown; params?: unknown };
  if (typeof post.text === "string") return post.text;
  if (Array.isArray(post.params)) {
    const params = post.params.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const param = item as { name?: unknown; value?: unknown };
      return typeof param.name === "string"
        ? [[param.name, typeof param.value === "string" ? param.value : ""] as [string, string]]
        : [];
    });
    if (params.length) return new URLSearchParams(params).toString();
  }
  return undefined;
}

export function parseHar(text: string): { entries: CaptureEntry[]; skipped: number } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("HAR 文件不是有效的 JSON。");
  }
  const log = data && typeof data === "object" ? (data as { log?: unknown }).log : undefined;
  const list = log && typeof log === "object" ? (log as { entries?: unknown }).entries : undefined;
  if (!Array.isArray(list)) throw new Error("HAR 文件缺少 log.entries。");
  const entries: CaptureEntry[] = [];
  let skipped = 0;
  for (const raw of list) {
    if (entries.length >= harMaxEntries) {
      skipped += 1;
      continue;
    }
    if (!raw || typeof raw !== "object") {
      skipped += 1;
      continue;
    }
    const item = raw as Record<string, unknown>;
    const request = item.request;
    if (!request || typeof request !== "object") {
      skipped += 1;
      continue;
    }
    const requestRecord = request as Record<string, unknown>;
    const method = typeof requestRecord.method === "string" ? requestRecord.method.toUpperCase() : "";
    const rawUrl = typeof requestRecord.url === "string" ? requestRecord.url.trim() : "";
    if (!(methods as readonly string[]).includes(method) || !/^https?:\/\//i.test(rawUrl)) {
      skipped += 1;
      continue;
    }
    try {
      new URL(rawUrl);
    } catch {
      skipped += 1;
      continue;
    }
    const url = maskUrl(rawUrl);
    const headers = maskHeaders(harHeaders(requestRecord.headers), url);
    const body = maskBody(harPostBody(requestRecord.postData), headerValue(headers, "content-type"));
    const parsedStart = typeof item.startedDateTime === "string" ? new Date(item.startedDateTime) : new Date();
    const at = Number.isNaN(parsedStart.getTime()) ? new Date() : parsedStart;
    const rawResponse = item.response;
    let outcome: CaptureEntry["outcome"];
    if (rawResponse && typeof rawResponse === "object") {
      const responseRecord = rawResponse as Record<string, unknown>;
      const status = typeof responseRecord.status === "number" && Number.isFinite(responseRecord.status)
        ? Math.trunc(responseRecord.status)
        : 0;
      if (status >= 100) {
        const content = responseRecord.content && typeof responseRecord.content === "object"
          ? responseRecord.content as Record<string, unknown>
          : {};
        const rawResponseBody = typeof content.text === "string" ? content.text : "";
        const responseHeaders = maskHeaders(harHeaders(responseRecord.headers), url);
        const responseBody = maskBody(rawResponseBody, headerValue(responseHeaders, "content-type")) ?? "";
        const size = typeof content.size === "number" && Number.isFinite(content.size) && content.size >= 0
          ? Math.trunc(content.size)
          : byteLength(responseBody);
        const time = typeof item.time === "number" && Number.isFinite(item.time) && item.time >= 0 ? item.time : 0;
        const response: HttpResponse = {
          status,
          status_text: typeof responseRecord.statusText === "string" ? responseRecord.statusText : "",
          headers: responseHeaders,
          body: responseBody,
          bytes_received: size,
          truncated: false,
          duration_ms: Math.round(time),
        };
        outcome = { response };
      } else {
        outcome = { error: typeof responseRecord._error === "string" ? responseRecord._error.replaceAll(rawUrl, url) : "HAR 记录无响应" };
      }
    } else {
      outcome = { error: "HAR 记录无响应" };
    }
    entries.push({
      id: crypto.randomUUID(),
      at,
      request: {
        method: method as HttpMethod,
        url,
        headers,
        body,
        timeout_ms: 30_000,
      },
      bodyOmitted: false,
      outcome,
    });
  }
  if (!entries.length) throw new Error("HAR 文件中没有可导入的有效请求。");
  return { entries, skipped };
}
