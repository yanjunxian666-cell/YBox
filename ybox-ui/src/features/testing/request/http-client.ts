import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "@/services/tauri";
import { readTestingSection } from "./testing-storage";

export const methods = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;
export type HttpMethod = (typeof methods)[number];

/** GET 与 HEAD 不发送请求体；其余方法在设置了请求体时发送。 */
export function methodSendsBody(method: HttpMethod): boolean {
  return method !== "GET" && method !== "HEAD";
}
export const bodyTypes = [
  { value: "none", label: "无" },
  { value: "json", label: "JSON" },
  { value: "merge-patch", label: "JSON Merge Patch" },
  { value: "json-patch", label: "JSON Patch" },
  { value: "text", label: "Text" },
  { value: "xml", label: "XML" },
  { value: "raw", label: "Raw" },
  { value: "form-data", label: "Form-data" },
  { value: "urlencoded", label: "Urlencode" },
  { value: "file", label: "文件" },
] as const;
export type BodyType = (typeof bodyTypes)[number]["value"];
export const authTypes = [
  { value: "none", label: "无" },
  { value: "bearer", label: "Bearer Token" },
  { value: "basic", label: "Basic Auth" },
  { value: "raw", label: "原始 Token（Authorization）" },
  { value: "token", label: "Token 请求头（token）" },
  { value: "x-token", label: "X-Token 请求头（X-Token）" },
  { value: "custom", label: "自定义请求头" },
] as const;
export type AuthType = (typeof authTypes)[number]["value"];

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
  authHeaderName?: string;
  timeoutSeconds: number;
  idempotencyKey?: string;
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
  http_version?: string;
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
    authType: "none", token: "", username: "", password: "", authHeaderName: "", timeoutSeconds: 30,
    allowPrivate: true,
  };
}

function enabledFields(fields: Field[]): Header[] {
  return fields.filter((field) => field.enabled && field.name.trim()).map(({ name, value }) => ({ name: name.trim(), value }));
}

const clientManagedHeaders = new Set([
  "host", "connection", "content-length", "keep-alive", "proxy-authorization",
  "te", "trailer", "transfer-encoding", "upgrade",
]);

export function isClientManagedHeader(name: string): boolean {
  return clientManagedHeaders.has(name.trim().toLowerCase());
}

export function stripClientManagedHeaders<T extends Header>(headers: T[]): T[] {
  return headers.filter(({ name }) => !isClientManagedHeader(name));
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

function assertJsonDocument(body: string, kind: "json" | "merge-patch" | "json-patch") {
  if (!body.trim()) throw new Error(kind === "json" ? "请求体不是有效的 JSON。" : "请填写 patch 文档。");
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    throw new Error(kind === "json-patch" ? "JSON Patch 不是有效的 JSON。" : kind === "merge-patch" ? "JSON Merge Patch 不是有效的 JSON。" : "请求体不是有效的 JSON。");
  }
  if (kind === "merge-patch" && (!value || typeof value !== "object" || Array.isArray(value))) {
    throw new Error("JSON Merge Patch 必须是对象。null 表示删除字段，数组会整体替换。");
  }
  if (kind === "json-patch") {
    if (!Array.isArray(value)) throw new Error("JSON Patch 必须是操作数组。");
    const operations = new Set(["add", "remove", "replace", "move", "copy", "test"]);
    for (const item of value) {
      const operation = item as { op?: unknown; path?: unknown };
      if (!operation || typeof operation !== "object" || !operations.has(String(operation.op)) || typeof operation.path !== "string") {
        throw new Error("JSON Patch 的每一项都需要 op 和 path。");
      }
    }
  }
}

function buildPayload(draft: RequestDraft): RequestPayload {
  if (!methodSendsBody(draft.method)) return {};
  switch (draft.bodyType) {
    case "none":
      return {};
    case "json":
      if (draft.body.trim()) assertJsonDocument(draft.body, "json");
      return { body: draft.body, contentType: "application/json" };
    case "merge-patch":
      assertJsonDocument(draft.body, "merge-patch");
      return { body: draft.body, contentType: "application/merge-patch+json" };
    case "json-patch":
      assertJsonDocument(draft.body, "json-patch");
      return { body: draft.body, contentType: "application/json-patch+json" };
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

function buildAuthHeader(draft: RequestDraft): Header {
  switch (draft.authType) {
    case "bearer":
      if (!draft.token.trim()) throw new Error("请输入 Bearer Token。");
      return { name: "Authorization", value: `Bearer ${draft.token.trim()}` };
    case "basic": {
      if (draft.username.includes(":")) throw new Error("Basic Auth 用户名不能包含冒号。");
      const bytes = new TextEncoder().encode(`${draft.username}:${draft.password}`);
      const base64 = btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
      return { name: "Authorization", value: `Basic ${base64}` };
    }
    case "raw":
      if (!draft.token.trim()) throw new Error("请输入 Token。");
      return { name: "Authorization", value: draft.token.trim() };
    case "token":
      if (!draft.token.trim()) throw new Error("请输入 Token。");
      return { name: "token", value: draft.token.trim() };
    case "x-token":
      if (!draft.token.trim()) throw new Error("请输入 Token。");
      return { name: "X-Token", value: draft.token.trim() };
    case "custom": {
      const name = draft.authHeaderName?.trim() ?? "";
      if (!name) throw new Error("请输入自定义授权请求头名称。");
      if (/\s|[:]/.test(name)) throw new Error("自定义授权请求头名称不能包含空格或冒号。");
      if (!draft.token.trim()) throw new Error("请输入授权值。");
      return { name, value: draft.token.trim() };
    }
    default:
      throw new Error("不支持的授权方式。");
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
  let headers = stripClientManagedHeaders(enabledFields(draft.headers));
  if (contentType && draft.bodyType === "form-data") {
    headers = headers.filter((header) => !isContentType(header));
  }
  if (contentType && !headers.some(isContentType)) {
    headers.push({ name: "Content-Type", value: contentType });
  }
  if (draft.authType !== "none") {
    const authHeader = buildAuthHeader(draft);
    if (headers.some(({ name }) => name.toLowerCase() === authHeader.name.toLowerCase())) {
      throw new Error(`已设置 ${authHeader.name} 请求头，请选择一种授权方式。`);
    }
    headers.push(authHeader);
  }
  const idempotencyKey = draft.idempotencyKey?.trim();
  if (idempotencyKey && methodSendsBody(draft.method) && draft.method !== "OPTIONS") {
    if (headers.some(({ name }) => name.toLowerCase() === "idempotency-key")) {
      throw new Error("已设置 Idempotency-Key 请求头，请只保留一处。");
    }
    headers.push({ name: "Idempotency-Key", value: idempotencyKey });
  }
  return {
    url: url.href,
    method: draft.method,
    headers,
    body,
    body_base64,
    allow_private: draft.allowPrivate !== false,
    timeout_ms: draft.timeoutSeconds * 1000,
  };
}

export function describeHttpResponse(response: HttpResponse, method?: HttpMethod): string[] {
  const header = (name: string) => response.headers.find((item) => item.name.toLowerCase() === name)?.value;
  const notes: string[] = [];
  const allow = header("allow");
  const location = header("location");
  if (method === "HEAD") {
    const length = header("content-length");
    notes.push(length
      ? `HEAD 不返回响应正文。Content-Length ${length} 表示对应 GET 的大小。`
      : "HEAD 不返回响应正文，请查看响应头中的类型、长度和缓存信息。");
  }
  if (method === "OPTIONS" && allow) {
    notes.push(`目标允许的方法：${allow}。Allow 不代表当前凭据已经获权调用。`);
  }
  if (response.status === 204) notes.push("204 表示处理成功，响应没有正文。");
  if (response.status === 304) notes.push("304 表示缓存仍有效，响应没有正文。");
  if (response.status === 405) {
    notes.push(allow ? `该方法不被允许。服务器声明允许：${allow}。` : "该方法不被目标资源允许。");
  }
  if (response.status >= 300 && response.status < 400 && response.status !== 304) {
    const guidance = response.status === 307 || response.status === 308
      ? "307/308 应保持原方法。"
      : response.status === 303
        ? "303 的后续请求应使用 GET。"
        : "301/302 的历史客户端可能把 POST 改成 GET。";
    notes.push(location
      ? `重定向到 ${location}。${guidance}当前客户端不自动跟随。`
      : `这是重定向响应，但没有 Location。${guidance}`);
  }
  if (response.status === 412) notes.push("条件请求未满足，例如 If-Match 与当前版本不一致，资源未被修改。");
  if (response.status === 429) {
    const retry = header("retry-after");
    notes.push(retry ? `请求被限流，建议 ${retry} 后再试。` : "请求被限流。");
  }
  const challenge = header("www-authenticate");
  if (response.status === 401 && challenge) notes.push(`需要认证：${challenge}`);
  const corsMethods = header("access-control-allow-methods");
  if (method === "OPTIONS" && corsMethods) notes.push(`跨源预检允许的方法：${corsMethods}。`);
  return notes;
}

export async function sendRequest(request: HttpRequest): Promise<HttpResponse> {
  if (isTauri()) return invoke<HttpResponse>("send_http_request", { request });
  const started = performance.now();
  try {
    const payload = request.body_base64 === undefined
      ? request.body
      : Uint8Array.from(atob(request.body_base64), (character) => character.charCodeAt(0));
    const sendsBody = methodSendsBody(request.method);
    const response = await fetch(request.url, {
      method: request.method,
      headers: request.headers.map(({ name, value }): [string, string] => [name, value]),
      body: sendsBody ? payload : undefined,
      credentials: "omit",
      redirect: "manual",
      signal: AbortSignal.timeout(request.timeout_ms),
    });
    if (response.type === "opaqueredirect") throw new Error("浏览器未公开重定向响应，请在桌面应用中查看。");
    const reader = request.method === "HEAD" ? undefined : response.body?.getReader();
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
  draft.headers = draft.headers.filter(({ name }) => !isClientManagedHeader(name));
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

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function curlFromRequest(request: HttpRequest): string {
  const lines = [`curl -X ${request.method} ${shellQuote(request.url)}`];
  for (const header of request.headers) {
    lines.push(`  -H ${shellQuote(`${header.name}: ${header.value}`)}`);
  }
  if (request.body !== undefined && methodSendsBody(request.method)) {
    lines.push(`  --data-raw ${shellQuote(request.body)}`);
  }
  return lines.join(" \\\n");
}

export function exportCurl(draft: RequestDraft): string {
  const request = buildRequest(draft);
  if (request.body_base64 === undefined) return curlFromRequest(request);
  const lines = [`curl -X ${request.method} ${shellQuote(request.url)}`];
  for (const header of request.headers) {
    lines.push(`  -H ${shellQuote(`${header.name}: ${header.value}`)}`);
  }
  lines.push(`  --data-binary ${shellQuote(`@${draft.bodyFile?.name ?? "file"}`)}`);
  return lines.join(" \\\n");
}

export type CodeLanguage = "curl" | "fetch" | "python";

export function generateCode(draft: RequestDraft, language: CodeLanguage): string {
  if (language === "curl") return exportCurl(draft);
  const request = buildRequest(draft);
  const hasBody = request.body !== undefined && methodSendsBody(request.method);
  if (language === "fetch") {
    const headers = request.headers.map(({ name, value }) => `    ${JSON.stringify(name)}: ${JSON.stringify(value)},`).join("\n");
    const body = hasBody ? `\n  body: ${JSON.stringify(request.body)},` : "";
    const fileNote = request.body_base64 !== undefined ? "\n// 文件请求请在 YBox 桌面应用中使用" : "";
    return `const response = await fetch(${JSON.stringify(request.url)}, {\n  method: ${JSON.stringify(request.method)},\n  headers: {\n${headers}\n  },${body}\n});\nconst text = await response.text();\nconsole.log(response.status, text);${fileNote}`;
  }
  const headers = request.headers.map(({ name, value }) => `        ${JSON.stringify(name)}: ${JSON.stringify(value)},`).join("\n");
  const data = hasBody ? `\n    data=${JSON.stringify(request.body)},` : "";
  const fileNote = request.body_base64 !== undefined ? "\n# 文件请求请在 YBox 桌面应用中使用" : "";
  return `import requests\n\nresponse = requests.request(\n    ${JSON.stringify(request.method)},\n    ${JSON.stringify(request.url)},\n    headers={\n${headers}\n    },${data}\n    timeout=${draft.timeoutSeconds},\n)\nprint(response.status_code)\nprint(response.text)${fileNote}`;
}

export function parseRawRequest(text: string): RequestDraft {
  const input = text.replace(/\r\n?/g, "\n").trim();
  if (!input) throw new Error("请粘贴 HTTP 请求报文。");
  if (isCurl(input)) return importCurl(input);
  const [head, ...rest] = input.split("\n\n");
  const lines = head.split("\n");
  const first = lines.shift()?.trim() ?? "";
  const match = /^([A-Za-z]+)\s+(\S+)(?:\s+HTTP\/[\d.]+)?$/.exec(first);
  if (!match) throw new Error("报文首行应为「METHOD URL HTTP/1.1」格式。");
  const method = match[1].toUpperCase();
  if (!(methods as readonly string[]).includes(method)) throw new Error(`不支持的请求方法：${match[1]}`);
  const url = match[2];
  if (!/^https?:\/\//i.test(url)) throw new Error("请求地址需以 http:// 或 https:// 开头。");
  const headers = lines.filter((line) => line.trim()).map((line) => {
    const index = line.indexOf(":");
    if (index <= 0) throw new Error(`请求头格式无效：${line}`);
    return { id: crypto.randomUUID(), enabled: true, name: line.slice(0, index).trim(), value: line.slice(index + 1).trim() };
  }).filter(({ name }) => !isClientManagedHeader(name));
  const body = rest.join("\n\n");
  const contentType = headers.find(({ name }) => name.toLowerCase() === "content-type")?.value.toLowerCase() ?? "";
  let bodyType: BodyType = "none";
  let bodyFields: Field[] = [];
  let bodyText = body;
  if (body) {
    if (contentType.includes("json-patch")) bodyType = "json-patch";
    else if (contentType.includes("merge-patch")) bodyType = "merge-patch";
    else if (contentType.includes("application/json")) bodyType = "json";
    else if (contentType.includes("xml")) bodyType = "xml";
    else if (contentType.includes("x-www-form-urlencoded")) {
      bodyType = "urlencoded";
      bodyFields = [...new URLSearchParams(body).entries()].map(([name, value]) => ({ id: crypto.randomUUID(), enabled: true, name, value }));
      bodyText = "";
    } else if (contentType.startsWith("text/")) bodyType = "text";
    else bodyType = "raw";
  }
  const draft = newDraft();
  return { ...draft, method: method as HttpMethod, url, headers, bodyType, body: bodyText, bodyFields };
}

export interface SavedRequest {
  id: string;
  name: string;
  at: string;
  draft: RequestDraft;
}

export interface RequestHistoryEntry {
  id: string;
  at: string;
  name: string;
  method: HttpMethod;
  url: string;
}

export const savedRequestsStorageKey = "ybox.testing.saved-requests.v1";
export const requestHistoryStorageKey = "ybox.testing.request-history.v1";

export function readSavedRequests(): SavedRequest[] {
  const stored = readTestingSection<SavedRequest[]>("saved_requests", []);
  return (Array.isArray(stored) ? stored : []).filter((entry) => entry && typeof entry.id === "string" && entry.draft);
}

export function readRequestHistory(): RequestHistoryEntry[] {
  const stored = readTestingSection<RequestHistoryEntry[]>("request_history", []);
  return (Array.isArray(stored) ? stored : []).filter((entry) => entry && typeof entry.id === "string" && typeof entry.url === "string");
}
