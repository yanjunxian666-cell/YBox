import type { CaptureEntry } from "./CaptureWorkspace";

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
        const requestContentType = headerValue(entry.request.headers, "content-type") ?? "";
        const responseContentType = headerValue(response?.headers ?? [], "content-type") ?? "";
        const postText = entry.request.body;
        const time = response?.duration_ms ?? 0;
        return {
          startedDateTime: entry.at.toISOString(),
          time,
          request: {
            method: entry.request.method,
            url: entry.request.url,
            httpVersion: "HTTP/1.1",
            cookies: parseCookies(headerValue(entry.request.headers, "cookie")),
            headers: entry.request.headers.map(({ name, value }) => ({ name, value })),
            queryString: parseQuery(entry.request.url),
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
            headers: response.headers.map(({ name, value }) => ({ name, value })),
            content: {
              size: response.bytes_received,
              mimeType: responseContentType,
              text: response.body,
            },
            redirectURL: headerValue(response.headers, "location") ?? "",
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
