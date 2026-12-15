import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "../../services/tauri";

export const methods = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;
export type HttpMethod = (typeof methods)[number];
export const bodyTypes = [
  { value: "none", label: "无" },
  { value: "json", label: "JSON" },
  { value: "text", label: "Text" },
  { value: "xml", label: "XML" },
  { value: "raw", label: "Raw" },
  { value: "form-data", label: "Form-data" },
  { value: "urlencoded", label: "Urlencode" },
  { value: "file", label: "文件" },
] as const;
export type BodyType = (typeof bodyTypes)[number]["value"];
export type AuthType = "none" | "bearer" | "basic";

export interface Header {
  name: string;
  value: string;
}

export interface Field extends Header {
  id: string;
  enabled: boolean;
}

interface BodyFile {
  name: string;
  mimeType: string;
  size: number;
  base64: string;
}

export interface RequestDraft {
  id: string;
  name: string;
  method: HttpMethod;
  url: string;
  params: Field[];
  headers: Field[];
  bodyType: BodyType;
  body: string;
  bodyFields?: Field[];
  bodyFile?: BodyFile;
  authType: AuthType;
  token: string;
  username: string;
  password: string;
  timeoutSeconds: number;
  allowPrivate?: boolean;
}

export interface HttpRequest {
  url: string;
  method: HttpMethod;
  headers: Header[];
  body?: string;
  body_base64?: string;
  timeout_ms: number;
  allow_private?: boolean;
}

export interface HttpResponse {
  status: number;
  status_text: string;
  headers: Header[];
  body: string;
  bytes_received: number;
  truncated: boolean;
  duration_ms: number;
}

const responseLimit = 1_048_576;
export const requestBodyLimit = 1_048_576;

export async function loadBodyFile(file: File): Promise<BodyFile> {
  if (file.size > requestBodyLimit) throw new Error("文件大小不能超过 1 MiB。");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const chunks: string[] = [];
  for (let start = 0; start < bytes.length; start += 8192) {
    chunks.push(String.fromCharCode(...bytes.subarray(start, start + 8192)));
  }
  return {
    name: file.name,
    mimeType: file.type || "application/octet-stream",
    size: file.size,
    base64: btoa(chunks.join("")),
  };
}

export function newField(name = "", value = ""): Field {
  return { id: crypto.randomUUID(), enabled: true, name, value };
}

export function newDraft(): RequestDraft {
  return {
    id: crypto.randomUUID(), name: "", method: "GET", url: "", params: [], headers: [],
    bodyType: "none", body: "", bodyFields: [], bodyFile: undefined,
    authType: "none", token: "", username: "", password: "", timeoutSeconds: 30,
  };
}

function enabledFields(fields: Field[]): Header[] {
  return fields.filter((field) => field.enabled && field.name.trim()).map(({ name, value }) => ({ name: name.trim(), value }));
}

export function parseUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error("请输入完整的 HTTP 或 HTTPS URL。");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("请输入完整的 HTTP 或 HTTPS URL。");
  }
  if (url.username || url.password) {
    throw new Error("请在授权页设置凭据。");
  }
  url.hash = "";
  return url;
}

interface RequestPayload {
  body?: string;
  body_base64?: string;
  contentType?: string;
}

function normalizeLineEndings(value: string) {
  return value.replace(/\r\n|\r|\n/g, "\r\n");
}

function multipartPayload(fields: Header[]): RequestPayload {
  const boundary = `ybox-${crypto.randomUUID()}`;
  const parts = fields.map(({ name, value }) => {
    const escapedName = normalizeLineEndings(name).replace(/[\x00-\x1f\x7f"\\]/g, (character) =>
      `%${character.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`,
    );
    return `--${boundary}\r\nContent-Disposition: form-data; name="${escapedName}"\r\n\r\n${normalizeLineEndings(value)}\r\n`;
  });
  return {
    body: `${parts.join("")}--${boundary}--\r\n`,
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

function buildPayload(draft: RequestDraft): RequestPayload {
  if (draft.method === "GET" || draft.method === "HEAD") return {};
  switch (draft.bodyType) {
    case "none":
      return {};
    case "json":
      if (draft.body.trim()) {
        try {
          JSON.parse(draft.body);
        } catch {
          throw new Error("请求体不是有效的 JSON。");
        }
      }
      return { body: draft.body, contentType: "application/json" };
    case "text":
      return { body: draft.body, contentType: "text/plain; charset=utf-8" };
    case "xml":
      return { body: draft.body, contentType: "application/xml; charset=utf-8" };
    case "raw":
      return { body: draft.body, contentType: "application/octet-stream" };
    case "form-data":
      return multipartPayload(enabledFields(draft.bodyFields ?? []));
    case "urlencoded": {
      const fields = enabledFields(draft.bodyFields ?? []);
      const params = new URLSearchParams(fields.map(({ name, value }) => [name, value]));
      return { body: params.toString(), contentType: "application/x-www-form-urlencoded" };
    }
    case "file":
      if (!draft.bodyFile) throw new Error("请选择请求体文件。");
      if (draft.bodyFile.size > requestBodyLimit) throw new Error("文件大小不能超过 1 MiB。");
      return { body_base64: draft.bodyFile.base64, contentType: draft.bodyFile.mimeType };
  }
}

export function buildRequest(draft: RequestDraft): HttpRequest {
  const url = parseUrl(draft.url);
  for (const param of enabledFields(draft.params)) url.searchParams.append(param.name, param.value);
  const { body, body_base64, contentType } = buildPayload(draft);
  if (body !== undefined && new TextEncoder().encode(body).length > requestBodyLimit) {
    throw new Error("请求体不能超过 1 MiB。");
  }
  const isContentType = ({ name }: Header) => name.toLowerCase() === "content-type";
  let headers = enabledFields(draft.headers);
  if (contentType && draft.bodyType === "form-data") {
    headers = headers.filter((header) => !isContentType(header));
  }
  if (contentType && !headers.some(isContentType)) {
    headers.push({ name: "Content-Type", value: contentType });
  }
  if (draft.authType !== "none") {
    if (headers.some(({ name }) => name.toLowerCase() === "authorization")) {
      throw new Error("已设置 Authorization 请求头，请选择一种授权方式。");
    }
    if (draft.authType === "bearer") {
      if (!draft.token.trim()) throw new Error("请输入 Bearer Token。");
      headers.push({ name: "Authorization", value: `Bearer ${draft.token.trim()}` });
    } else {
      if (draft.username.includes(":")) throw new Error("Basic Auth 用户名不能包含冒号。");
      const bytes = new TextEncoder().encode(`${draft.username}:${draft.password}`);
      const base64 = btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
      headers.push({ name: "Authorization", value: `Basic ${base64}` });
    }
  }
  return {
    url: url.href,
    method: draft.method,
    headers,
    body,
    body_base64,
    allow_private: draft.allowPrivate === true,
    timeout_ms: draft.timeoutSeconds * 1000,
  };
}

export async function sendRequest(request: HttpRequest): Promise<HttpResponse> {
  if (isTauri()) return invoke<HttpResponse>("send_http_request", { request });
  const started = performance.now();
  try {
    const payload = request.body_base64 === undefined
      ? request.body
      : Uint8Array.from(atob(request.body_base64), (character) => character.charCodeAt(0));
    const response = await fetch(request.url, {
      method: request.method,
      headers: request.headers.map(({ name, value }): [string, string] => [name, value]),
      body: payload,
      credentials: "omit",
      redirect: "manual",
      signal: AbortSignal.timeout(request.timeout_ms),
    });
    if (response.type === "opaqueredirect") throw new Error("浏览器未公开重定向响应，请在桌面应用中查看。");
    const reader = response.body?.getReader();
    const decoder = new TextDecoder();
    let body = "";
    let bytes_received = 0;
    let truncated = false;
    if (reader) {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          const remaining = responseLimit - bytes_received;
          const chunk = value.subarray(0, remaining);
          body += decoder.decode(chunk, { stream: true });
          bytes_received += chunk.length;
          if (value.length > remaining) {
            truncated = true;
            await reader.cancel();
            break;
          }
        }
        body += decoder.decode();
      } finally {
        reader.releaseLock();
      }
    }
    return {
      status: response.status,
      status_text: response.statusText,
      headers: Array.from(response.headers, ([name, value]) => ({ name, value })),
      body,
      bytes_received,
      truncated,
      duration_ms: Math.round(performance.now() - started),
    };
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") throw new Error("请求超时。");
    if (error instanceof TypeError) throw new Error("浏览器请求失败。请检查地址和跨域设置，或在桌面应用中重试。");
    throw error;
  }
}

export function isCredentialField(name: string): boolean {
  return /authorization|cookie|password|passphrase|secret|token|api[-_]?key/i.test(name);
}

export function redactHeaders(headers: Header[]): Header[] {
  return headers.map((header) => isCredentialField(header.name) ? { ...header, value: "••••••••" } : header);
}

function tokenizeCurl(command: string): string[] {
  const tokens: string[] = [];
  let token = "";
  let quote: "'" | '"' | undefined;
  let hasToken = false;
  const input = command.replace(/[\\^\x60]\r?\n/g, " ").trim();
  for (let position = 0; position < input.length; position += 1) {
    const char = input[position];
    if (char === quote) {
      quote = undefined;
    } else if (!quote && (char === "'" || char === '"')) {
      quote = char;
      hasToken = true;
    } else if (!quote && /\s/.test(char)) {
      if (hasToken) tokens.push(token);
      token = "";
      hasToken = false;
    } else if (char === "\\" && quote !== "'" && (!quote || /[\\"]/.test(input[position + 1] ?? ""))) {
      const next = input[position + 1];
      if (next == null) throw new Error("cURL 命令末尾缺少转义字符。");
      token += next;
      hasToken = true;
      position += 1;
    } else {
      token += char;
      hasToken = true;
    }
  }
  if (quote) throw new Error("cURL 命令中有未闭合的引号。");
  if (hasToken) tokens.push(token);
  return tokens;
}

export function isCurl(value: string): boolean {
  return /^\s*curl(?:\.exe)?\s/i.test(value);
}

export function importCurl(command: string): RequestDraft {
  if (!isCurl(command)) throw new Error("请粘贴一条 cURL 命令。");
  const args = tokenizeCurl(command).slice(1);
  const draft = newDraft();
  let method: string | undefined;
  const payloads: string[] = [];
  const readOption = (option: string) => {
    const value = args.shift();
    if (value == null) throw new Error(`${option} 缺少参数。`);
    return value;
  };
  while (args.length) {
    const option = args.shift()!;
    switch (option) {
      case "-X":
      case "--request":
        method = readOption(option).toUpperCase();
        break;
      case "-I":
      case "--head":
        method = "HEAD";
        break;
      case "-H":
      case "--header": {
        const raw = readOption(option);
        const separator = raw.indexOf(":");
        if (separator < 1) throw new Error("请求头应采用键和值的格式。");
        draft.headers.push(newField(raw.slice(0, separator).trim(), raw.slice(separator + 1).trimStart()));
        break;
      }
      case "-d":
      case "--data":
      case "--data-raw":
      case "--data-binary":
      case "--json": {
        const value = readOption(option);
        if (option !== "--data-raw" && value.startsWith("@")) throw new Error("请将文件内容直接填写到请求体。");
        payloads.push(value);
        if (option === "--json") draft.bodyType = "json";
        break;
      }
      case "--url":
        if (draft.url) throw new Error("请一次导入一个请求。");
        draft.url = readOption(option);
        break;
      case "-s":
      case "-S":
      case "-sS":
      case "--silent":
      case "--show-error":
        break;
      default:
        if (option.startsWith("-")) throw new Error(`暂不支持 cURL 参数 ${option}。`);
        if (draft.url) throw new Error("请一次导入一个请求。");
        draft.url = option;
    }
  }
  const url = parseUrl(draft.url);
  const selectedMethod = method ?? (payloads.length ? "POST" : "GET");
  if (!methods.some((value) => value === selectedMethod)) throw new Error(`暂不支持 HTTP 方法 ${selectedMethod}。`);
  const contentType = draft.headers.find(({ name }) => name.toLowerCase() === "content-type")?.value;
  draft.method = selectedMethod as HttpMethod;
  draft.url = url.href;
  if (payloads.length) {
    draft.bodyType = draft.bodyType === "json" || contentType?.includes("json") ? "json" : "text";
    draft.body = payloads.join("&");
    if (draft.bodyType === "text" && !contentType) draft.headers.push(newField("Content-Type", "application/x-www-form-urlencoded"));
    if (draft.bodyType === "json" && !draft.headers.some(({ name }) => name.toLowerCase() === "accept")) {
      draft.headers.push(newField("Accept", "application/json"));
    }
  }
  return draft;
}
